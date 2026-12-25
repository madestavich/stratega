#!/usr/bin/env node
/**
 * Чи показує переглядач боїв (npm run viewer) ті самі бої, що й навчання.
 *
 * Сервер переглядача грає матч кодом навчання і запам'ятовує армії й відбиток кожного бою. Тут кожен
 * бій прокручується кодом сторінки (bots/viewer-battle.js) так, як його крутить людина: розстановка
 * довільної тривалості, різна частота кадрів, швидкості ×0.5-×8, паузи, «до кінця» посеред бою,
 * рендер після кожного кадру. Відбиток і тривалість мають збігтися з навчанням.
 *
 *   node bots/check-viewer.mjs [--matches 20] [--state bots-data/state.json] [--sanity]
 */
import path from "path";
import { fileURLToPath } from "url";
import { silenceGameLogs, mulberry32 } from "./engine.mjs";
import { loadShared } from "../debug/desyncTest.js";
import { parseArgs } from "./train.mjs";
import { createViewer } from "./viewer-server.mjs";
import { createBattle, idle, startBattle, step, isOver, verdict, render } from "./viewer-battle.js";

const { print } = silenceGameLogs();
const SPEEDS = [0.5, 1, 2, 4, 8];

let fakeNow = 0;
Object.defineProperty(globalThis, "performance", { value: { now: () => fakeNow }, configurable: true, writable: true });

async function watch(shared, round, rng, sanity = false) {
  await new Promise((r) => setImmediate(r));
  const b = await createBattle(shared, round);
  const ctx = shared.ctx;
  const canvas = shared.canvas;
  const fps = [30, 60, 144][Math.floor(rng() * 3)];
  const frame = () => (rng() < 0.03 ? 100 + rng() * 400 : 1000 / fps + (rng() - 0.5) * 6);
  // розстановка: скільки людина дивиться до «Старт»
  for (let t = rng() * 4000; t > 0; ) {
    const dt = frame();
    t -= dt;
    fakeNow += dt;
    idle(b, dt);
    render(b, ctx, canvas, null);
  }
  startBattle(b);
  let speed = SPEEDS[Math.floor(rng() * SPEEDS.length)];
  const skipAt = rng() < 0.3 ? Math.floor(rng() * 300) : Infinity;
  let frames = 0;
  while (!isOver(b)) {
    const dt = frame();
    fakeNow += dt;
    frames++;
    // --sanity: навмисна зміна бою посеред перегляду, щоб показати, що перевірка таке ловить
    if (sanity && frames === 60 && b.w.objectManager.objects[0]) b.w.objectManager.objects[0].health -= 0.01;
    if (rng() < 0.01) speed = SPEEDS[Math.floor(rng() * SPEEDS.length)];
    if (rng() < 0.005) {
      // пауза: кадри йдуть, бій стоїть
      for (let k = 0; k < 30; k++) render(b, ctx, canvas, null);
      continue;
    }
    if (frames > skipAt) step(b, 1000 / 60); // «до кінця» - без рендера
    else {
      step(b, dt, speed);
      render(b, ctx, canvas, null);
    }
  }
  b.w.spellManager?.stopBattle?.();
  return verdict(b);
}

export async function checkViewer(argv) {
  const args = parseArgs(argv);
  const n = +(args.matches ?? 20);
  const viewer = await createViewer({ statePath: args.state ? path.resolve(args.state) : null });
  const list = await viewer.bots();
  // конфіги гри - ті, що сервер віддає браузеру (з накладкою балансу зі стану), завантажені заново,
  // як їх вантажить сторінка, а не спільні з рушієм матчів
  const diskFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => {
    const t = viewer.configText(new URL(url, "http://localhost").pathname);
    return t === null ? diskFetch(url, o) : { ok: true, status: 200, json: async () => JSON.parse(t), text: async () => t };
  };
  const shared = await loadShared();
  globalThis.fetch = diskFetch;
  const all = Object.values(list.races).flatMap((r) => [...r.pop, ...r.hall]);
  const rng = mulberry32(4242);
  let battles = 0;
  const bad = [];
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    const a = all[Math.floor(rng() * all.length)];
    const b = all[Math.floor(rng() * all.length)];
    const q = new URLSearchParams({ a: a.id, b: b.id, rounds: String(4 + Math.floor(rng() * 9)), seed: String(1 + i) });
    const m = await viewer.match(q);
    for (const r of m.rounds) {
      battles++;
      const v = await watch(shared, r, rng, !!args.sanity);
      if (!v.same) bad.push(`${a.id} vs ${b.id} seed ${m.seed} раунд ${r.round}: ${v.ticks}/${r.ticks} тіків`);
    }
  }
  return { matches: n, battles, bad, seconds: (Date.now() - t0) / 1000 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await checkViewer(process.argv.slice(2));
  print(`Матчів: ${r.matches}, боїв: ${r.battles}, ${r.seconds.toFixed(0)} с.`);
  if (r.bad.length) print(`РОЗБІЖНОСТЕЙ ${r.bad.length}:\n${r.bad.slice(0, 10).join("\n")}`);
  else print("Усі бої в переглядачі такі самі, як у навчанні.");
  process.exit(r.bad.length ? 1 : 0);
}
