#!/usr/bin/env node
/**
 * Переглядач боїв ботів: локальна сторінка, де можна вибрати двох ботів (за расою, з популяцій
 * і зали слави, з рейтингом Elo) і подивитися їхній матч з анімаціями гри.
 *
 *   npm run viewer   (сторінка відкриється в браузері сама; або node bots/viewer-server.mjs [--port 8090] [--state ...] [--open])
 *   адреса: http://localhost:8090/
 *
 * Як це влаштовано, щоб бачене збігалося з навчанням:
 *  - матч (покупки, розстановка, герой, закляття) грає той самий код, що й навчання (bots/match.mjs),
 *    тут, у Node, з тією ж накладкою балансу, що в стані навчання;
 *  - кожен бій сторінка показує рушієм і рендером самої гри (SimWorld з debug/desyncTest.js,
 *    advanceSimulation, objectManager.renderAll, spellManager.render, фон карти гри);
 *  - сторінка рахує відбиток бою і порівнює його з відбитком навчання: «збігається» означає,
 *    що бій на екрані тік у тік такий самий, як у навчанні.
 * Сервер слухає лише цей комп'ютер (127.0.0.1) і нічого не пише у файли стану.
 */
import fs from "fs";
import http from "http";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import { ROOT, loadEngine, silenceGameLogs, hashString } from "./engine.mjs";
import { playMatch } from "./match.mjs";
import { parseArgs } from "./train.mjs";
import { fullSettings, settingsFromArgs, roundsOf, matchOpts, describeSettings } from "./settings.mjs";
import { applyOverlayToFiles } from "./apply-balance.mjs";

const { print } = silenceGameLogs();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/** Довжина матчу для перегляду: середина діапазону навчання */
function typicalRounds(settings) {
  const { lo, hi } = roundsOf(settings);
  return Math.round((lo + hi) / 2);
}

const prettyKey = (k) => k.replace(/_/g, " ");

export async function createViewer({ statePath } = {}) {
  const engine = await loadEngine();
  const files = [statePath, path.join(ROOT, "bots-data", "state.json"), path.join(ROOT, "bots", "seed-state.json")].filter(Boolean);

  // стан навчання читаємо заново, коли файл змінився (навчання поруч зберігає його щохвилини)
  let cache = { file: null, mtime: 0, state: null };
  function readState() {
    const file = files.find((f) => fs.existsSync(f));
    if (!file) throw new Error("Немає ні bots-data/state.json, ні bots/seed-state.json");
    const mtime = fs.statSync(file).mtimeMs;
    if (cache.file !== file || cache.mtime !== mtime) {
      // файл пишеться атомарно (перейменуванням), тож читаємо або старий, або новий цілим
      cache = { file, mtime, state: JSON.parse(fs.readFileSync(file, "utf8")) };
    }
    return cache;
  }

  // накладка балансу зі стану: ті самі ціни й сила в матчі (Node) і в браузері (конфіги гри)
  let overlayKey = null;
  let configTexts = null;
  async function useOverlay(state) {
    const overlay = state.overlay || {};
    const key = JSON.stringify(overlay);
    if (key === overlayKey) return;
    if (Object.keys(overlay).length) {
      const t = await applyOverlayToFiles(overlay); // застосовує накладку й до рушія
      configTexts = {
        "/game_configs/races.json": t.racesText,
        "/game_configs/spells.json": t.spellsText,
        "/game_configs/progression.json": t.progressionText,
      };
    } else {
      engine.applyOverlay({});
      configTexts = null;
    }
    overlayKey = key;
  }

  function botInfo(m, kind) {
    const g = m.genome;
    const heroDef = g.hero ? engine.rules.heroDef(g.hero) : null;
    const prefs = Object.entries(g.pref || {})
      .filter(([k]) => engine.units[k])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k]) => prettyKey(k));
    return {
      id: g.id,
      race: g.race,
      kind,
      rating: Math.round(m.rating),
      games: m.games || 0,
      winShare: m.games ? Math.round((100 * (m.score || 0)) / m.games) : null,
      gen: kind === "hall" ? m.gen : g.born,
      hero: g.hero || null,
      heroName: heroDef?.name || g.hero || null,
      likes: prefs,
    };
  }

  function findGenome(state, id) {
    for (const pop of Object.values(state.pops || {})) for (const m of pop) if (m.genome.id === id) return m.genome;
    for (const h of state.hall || []) if (h.genome.id === id) return h.genome;
    return null;
  }

  async function bots() {
    const { file, state } = readState();
    await useOverlay(state);
    const races = {};
    for (const [race, pop] of Object.entries(state.pops || {})) {
      races[race] = { pop: pop.map((m) => botInfo(m, "pop")).sort((a, b) => b.rating - a.rating), hall: [] };
    }
    for (const h of state.hall || []) {
      const r = h.genome.race;
      races[r] ||= { pop: [], hall: [] };
      // бот, що й досі в популяції, - один рядок з позначкою зали слави (рейтинг поточний)
      const inPop = races[r].pop.find((b) => b.id === h.genome.id);
      if (inPop) inPop.inHall = true;
      else races[r].hall.push(botInfo(h, "hall"));
    }
    for (const r of Object.values(races)) r.hall.sort((a, b) => b.rating - a.rating);
    return {
      balanceId: hashString(overlayKey),
      source: path.relative(ROOT, file).replace(/\\/g, "/"),
      updated: state.updated || null,
      matches: state.matches || 0,
      settings: { ...fullSettings(state.settings), typicalRounds: typicalRounds(state.settings), text: describeSettings(state.settings) },
      races,
    };
  }

  async function match(q) {
    const { state } = readState();
    await useOverlay(state);
    const a = findGenome(state, q.get("a"));
    const b = findGenome(state, q.get("b"));
    if (!a || !b) throw Object.assign(new Error("Бота не знайдено (можливо, його вже замінила еволюція - оновіть список)"), { status: 404 });
    // умови з форми сторінки; порожні поля - як у навчанні
    let asked;
    try {
      asked = settingsFromArgs(Object.fromEntries([...q].filter(([, v]) => v !== "")));
    } catch (e) {
      throw Object.assign(e, { status: 400 });
    }
    const settings = { ...state.settings, ...asked };
    const opts = matchOpts(settings);
    const rounds = typicalRounds(settings);
    const seed = (+(q.get("seed") || 1) >>> 0) || 1;
    const t0 = Date.now();
    const result = await playMatch(engine, a, b, { ...opts, seed, rounds, record: true });
    return {
      seed,
      rounds,
      ms: Date.now() - t0,
      balanceId: hashString(overlayKey),
      bots: [a.id, b.id],
      ...result,
    };
  }

  function sendJson(res, code, data) {
    const body = JSON.stringify(data);
    res.writeHead(code, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
    res.end(body);
  }

  // запити до сервера гри (кімнати, гроші) переглядачу не потрібні
  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    const p = decodeURIComponent(url.pathname);
    try {
      if (p === "/api/bots") return sendJson(res, 200, await bots());
      if (p === "/api/match") return sendJson(res, 200, await match(url.searchParams));
      if (p === "/" || p === "/index.html") {
        res.writeHead(302, { Location: "/bots/viewer.html" });
        return res.end();
      }
      if (configTexts?.[p]) {
        res.writeHead(200, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
        return res.end(configTexts[p]);
      }
      // статичні файли гри з кореня репозиторію, без виходу за його межі
      const file = path.resolve(ROOT, "." + p);
      if (!file.startsWith(ROOT + path.sep) || p.includes("\0")) return sendJson(res, 403, { error: "forbidden" });
      const rel = path.relative(ROOT, file).split(path.sep)[0];
      if (rel === "bots-data" || rel === ".git" || rel === "node_modules" || rel === "server") return sendJson(res, 404, { error: "not found" });
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return sendJson(res, 404, { error: "not found" });
      res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Cache-Control": "no-cache" });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      sendJson(res, e.status || 500, { error: String(e.message || e) });
    }
  }

  // матчі грає один рушій по черзі (кожен запит чекає попередній), щоб накладки не змішувались;
  // файли гри віддаються одразу
  let queue = Promise.resolve();
  const serialized = (req, res) => {
    if (!req.url.startsWith("/api/") && !req.url.startsWith("/game_configs/")) return handle(req, res);
    const run = queue.then(() => handle(req, res));
    queue = run.catch(() => {});
    return run;
  };
  return { engine, bots, match, handle: serialized, readState, configText: (p) => configTexts?.[p] ?? null };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const port = +(args.port || 8090);
  const viewer = await createViewer({ statePath: args.state ? path.resolve(args.state) : null });
  const { file } = viewer.readState();
  await viewer.bots(); // накладка балансу готова ще до першого запиту сторінки
  const server = http.createServer((req, res) => viewer.handle(req, res));
  server.on("error", (e) => {
    print(e.code === "EADDRINUSE" ? `Порт ${port} зайнятий. Запустіть з іншим: npm run viewer -- --port ${port + 1}` : String(e));
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    print(`Переглядач боїв: http://localhost:${port}/`);
    print(`Боти з ${path.relative(ROOT, file)}. Зупинити: Ctrl+C.`);
    if (args.open) openBrowser(`http://localhost:${port}/`);
  });
}

/** Відкриває сторінку в браузері за замовчуванням (Windows, macOS, Linux) */
function openBrowser(url) {
  const [cmd, argv] =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, argv, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // немає браузера - адреса вже надрукована вище
  }
}
