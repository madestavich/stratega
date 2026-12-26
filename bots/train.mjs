#!/usr/bin/env node
/**
 * Самонавчання ботів Stratega і підбір балансу.
 *
 * Кожна раса має свою популяцію ботів (геноми, bots/bot.mjs). Боти грають повні матчі одне
 * з одним (bots/match.mjs), рейтинг Ело рахується за часткою виграних раундів. Коли кожен бот
 * зіграв досить, слабші боти замінюються мутованими нащадками сильніших (еволюційне навчання).
 * Відбір іде між ботами з тим самим героєм, тож кожен герой раси має своїх ботів. Найкращі потрапляють у "зал слави" і лишаються суперниками, щоб
 * боти не забували старі стратегії. За статистикою матчів (bots/balance.mjs) підбираються ціни.
 *
 * Увесь стан - один JSON-файл, тому навчання можна запускати короткими сесіями (cron):
 * кожен запуск продовжує з того місця, де зупинився попередній.
 *
 *   node bots/train.mjs --state bots-data/state.json --minutes 4 [--workers 1] [--tune]
 *
 * Параметри:
 *   --state FILE      файл стану (створюється, якщо немає)
 *   --minutes N       скільки хвилин грати в цьому запуску (за замовчуванням 4; 0 - без обмеження)
 *   --matches N       або скільки матчів зіграти
 *   --workers N       потоків (ядер) для матчів; 1 - без потоків (для слабкого хостингу)
 *   --tune            підбирати ціни (інакше ціни не змінюються)
 *   --tune-every N    крок підбору цін кожні N матчів (600)
 *   --tune-step X     найбільший крок зміни за раз (0.06); менший - плавніше, для доведення
 *   --tune-race-rate X  чутливість цін раси до її вінрейту (0.5)
 *   --per-hero N      ботів на кожного героя раси (2)
 *   --rounds N|A-B    раундів у матчі: число або діапазон, напр. 8-16 (8-16)
 *   --battle-time N   ліміт бою в секундах; 0 - до кінця бою (120)
 *   --gold N          стартове золото (1000)
 *   --income N        дохід за раунд (200)
 *   --unit-limit N    ліміт юнітів на гравця (40)
 *   --mix P           % матчів на випадкових умовах, щоб боти були універсальними (50)
 *                     умови матчу запам'ятовуються у стані (bots/settings.mjs)
 *   --rest P          частка часу на відпочинок між матчами, 0..0.9 (0) - менше навантаження на сервер
 *   --races a,b       тільки ці раси
 *   --quiet           без виводу
 */
import fs from "fs";
import os from "os";
import path from "path";
import { Worker } from "worker_threads";
import { fileURLToPath } from "url";
import { loadEngine, mulberry32, silenceGameLogs, hashString } from "./engine.mjs";
import { randomGenome, completeGenome, mutate, crossover } from "../game/bot/bot.js";
import { playMatch } from "./match.mjs";
import { tuneStep } from "./balance.mjs";
import { settingsFromArgs, fullSettings, roundsOf, matchOpts, nextMatchSettings } from "./settings.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { print } = silenceGameLogs();

export function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith("--")) continue;
    const name = k.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) a[name] = true;
    else {
      a[name] = next;
      i++;
    }
  }
  return a;
}

const DECAY = 0.998; // вага старих матчів у статистиці (період напіврозпаду ~350 матчів)
const ELO_K = 24;
const STATS_GOLD = 3200; // витрати гравця за звичайний матч (1000 + 11 × 200): вага одного матчу в статистиці цін
const HALL_PER_HERO = 2;
const HALL_PER_RACE = 12;
const ALL_MODE_HEROES = 6; // у режимі "Всі раси" героїв понад 50 - одночасно вчаться лише стільки
const NEW_HERO_EVERY = 10; // раз на стільки поколінь найслабший з них поступається іншому герою

export function newState(engine, opts, rng) {
  // "all" - режим кімнати "Всі раси": обидва гравці купують будь-яких юнітів (і нейтральних)
  const races = opts.races || [...engine.races, "all"];
  const pops = {};
  for (const race of races) {
    pops[race] = nicheHeroes(engine, race, [], rng).flatMap((hero) =>
      Array.from({ length: opts.perHero }, () => member({ ...randomGenome(engine, race, rng), hero }, 1000))
    );
  }
  return {
    version: 1,
    created: new Date().toISOString(),
    updated: null,
    settings: { perHero: opts.perHero, races, ...fullSettings(opts.settings) },
    overlay: { costs: {} },
    overlayVersion: 0,
    pops,
    hall: [],
    gen: Object.fromEntries(races.map((r) => [r, 0])),
    matches: 0,
    seed: Math.floor(rng() * 2 ** 31),
    stats: emptyStats(),
    tune: { last: 0, history: [] },
    runs: [],
  };
}

function member(genome, rating) {
  return { genome, rating, games: 0, since: 0, score: 0 };
}

/**
 * Стан, збережений до генів пристосування або до ніш героїв: краща половина ботів грає як досі,
 * решта пробує випадкові гени пристосування; кожен герой отримує своїх ботів.
 */
function upgradePops(engine, state) {
  const rng = mulberry32(hashString(`ctx:${state.seed}`));
  const perHero = (state.settings.perHero ??= 2);
  delete state.settings.pop;
  for (const [race, pop] of Object.entries(state.pops)) {
    const byRating = [...pop].sort((a, b) => b.rating - a.rating);
    byRating.forEach((m, i) => (m.genome = completeGenome(m.genome, i < pop.length / 2 ? null : rng)));
    const heroes = nicheHeroes(engine, race, pop, rng);
    const full = heroes.length * perHero === pop.length && heroes.every((h) => pop.filter((m) => m.genome.hero === h).length === perHero);
    if (!full) state.pops[race] = fillNiches(engine, race, byRating, heroes, perHero, perHero, state.gen[race], rng);
  }
}

export function emptyStats() {
  return { races: {}, matchups: {}, units: {}, unitsAll: {}, spells: {}, skills: {}, heroes: {}, rounds: 0, timeouts: 0, ticks: 0 };
}

function decayStats(st) {
  const d = (o) => {
    for (const v of Object.values(o)) for (const k of Object.keys(v)) v[k] *= DECAY;
  };
  d(st.races);
  d(st.matchups);
  d(st.units);
  d((st.unitsAll ||= {}));
  d(st.spells);
  d(st.skills);
  d(st.heroes);
}

/** Облік матчу в статистиці. s - частка раундів, виграних гравцем A (0..1) */
export function recordStats(st, result, s, countRaces = true) {
  decayStats(st);
  const [pa, pb] = result.players;
  const add = (obj, key, field, v) => {
    obj[key] ||= {};
    obj[key][field] = (obj[key][field] || 0) + v;
  };
  const allMode = pa.race === "all" || pb.race === "all";
  if (countRaces && !allMode && pa.race !== pb.race) {
    for (const [p, v] of [
      [pa, s],
      [pb, 1 - s],
    ]) {
      add(st.races, p.race, "g", 1);
      add(st.races, p.race, "w", v);
    }
    const key = [pa.race, pb.race].sort().join("|");
    add(st.matchups, key, "g", 1);
    add(st.matchups, key, "w", pa.race < pb.race ? s : 1 - s);
  }
  for (const [p, v] of [
    [pa, s],
    [pb, 1 - s],
  ]) {
    // умови матчів різні: без цього багаті матчі переважили б решту в підборі цін
    const weight = STATS_GOLD / Math.max(1, Object.values(p.spent).reduce((a, b) => a + b, 0));
    for (const [key, spent] of Object.entries(p.spent)) {
      const gold = spent * weight;
      if (key.startsWith("spell:")) {
        add(st.spells, key.slice(6), "win", gold * v);
        add(st.spells, key.slice(6), "lose", gold * (1 - v));
      } else {
        const bucket = allMode ? st.unitsAll : st.units;
        add(bucket, key, "win", gold * v);
        add(bucket, key, "lose", gold * (1 - v));
      }
    }
    for (const [id, lvl] of Object.entries(p.skills || {})) {
      add(st.skills, id, "win", lvl * v);
      add(st.skills, id, "lose", lvl * (1 - v));
    }
    if (p.hero) {
      add(st.heroes, p.hero, "g", 1);
      add(st.heroes, p.hero, "w", v);
    }
  }
  // чи вирішує перший раунд матч (сніжний ком: досвід героя за вбивства)
  st.firstRound ||= { n: 0, same: 0 };
  if (result.winner && result.rounds[0]?.winner) {
    st.firstRound.n++;
    if (result.rounds[0].winner === result.winner) st.firstRound.same++;
  }
  for (const r of result.rounds) {
    st.rounds++;
    st.ticks += r.ticks;
    if (r.timeout) st.timeouts++;
  }
}

function eloExpected(ra, rb) {
  return 1 / (1 + Math.pow(10, (rb - ra) / 400));
}

/** Вибір пари для матчу: раси рівномірно, бот - з меншою кількістю ігор; іноді суперник із залу слави */
function pickPair(state, rng) {
  const all = state.settings.races;
  const races = all.filter((r) => r !== "all");
  // режим "Всі раси" грає лише сам із собою (обидва гравці в ньому)
  const raceA = all[Math.floor(rng() * all.length)];
  let raceB = raceA === "all" ? "all" : races[Math.floor(rng() * races.length)];
  if (raceA !== "all" && races.length > 1 && raceB === raceA && rng() < 0.7)
    raceB = races[(races.indexOf(raceA) + 1 + Math.floor(rng() * (races.length - 1))) % races.length];
  const pickMember = (race) => {
    const pop = state.pops[race];
    const sorted = [...pop].sort((x, y) => x.since - y.since);
    return sorted[Math.floor(Math.pow(rng(), 2) * sorted.length)];
  };
  const a = pickMember(raceA);
  let b;
  let fromHall = false;
  const hall = state.hall.filter((h) => h.genome.race === raceB);
  if (hall.length && rng() < 0.15) {
    b = hall[Math.floor(rng() * hall.length)];
    fromHall = true;
  } else {
    b = pickMember(raceB);
    if (b === a) b = state.pops[raceB].find((m) => m !== a) || a;
  }
  return { a, b, fromHall };
}

/**
 * Герої, за яких у популяції є свої місця: усі герої раси, а в режимі "Всі раси" - кілька різних
 * (ті, що вже в популяції, від найсильнішого, і випадкові на вільні місця).
 */
function nicheHeroes(engine, race, pop, rng) {
  const ids = engine.rules.heroesForRace(race).map(([id]) => id);
  if (race !== "all") return ids;
  const heroes = [...new Set([...pop].sort((a, b) => b.rating - a.rating).map((m) => m.genome.hero))].slice(0, ALL_MODE_HEROES);
  while (heroes.length < Math.min(ALL_MODE_HEROES, ids.length)) heroes.push(newHero(ids, heroes, rng));
  return heroes;
}

function newHero(ids, taken, rng) {
  const free = ids.filter((id) => !taken.includes(id));
  return free[Math.floor(rng() * free.length)];
}

/**
 * Нова популяція: у кожного героя лишаються keep його найкращих ботів, решта з perHero місць -
 * нащадки. pop відсортована за рейтингом.
 */
function fillNiches(engine, race, pop, heroes, perHero, keep, gen, rng) {
  const elite = new Map(heroes.map((hero) => [hero, pop.filter((m) => m.genome.hero === hero).slice(0, keep)]));
  const best = pop[0];
  const next = [];
  for (const hero of heroes) {
    const own = elite.get(hero);
    next.push(...own);
    for (let i = own.length; i < perHero; i++) {
      const id = `${race}-g${gen}-${Math.floor(rng() * 1e9).toString(36)}`;
      // герой без своїх ботів починає з найкращого бота раси
      const parent = own.length ? own[Math.floor(rng() * own.length)] : best;
      let g;
      const roll = rng();
      if (roll < 0.05) {
        // зрідка - зовсім новий бот, щоб не застрягати в одній стратегії
        g = randomGenome(engine, race, rng, id);
      } else if (roll < 0.35) {
        // вдалі гени можна перейняти і в бота з іншим героєм
        const others = pop.filter((m) => m !== parent);
        const other = others[Math.floor(Math.pow(rng(), 2) * others.length)] || parent;
        g = mutate(engine, crossover(parent.genome, other.genome, rng, id), rng, 0.5, id);
      } else {
        g = mutate(engine, parent.genome, rng, 1, id);
      }
      g.hero = hero;
      g.born = gen;
      next.push(member(g, parent.rating - 30));
    }
  }
  return next;
}

/** Найкращий бот кожного героя - у зал слави; зайві найслабші вибувають */
function updateHall(state, race, pop, heroes, gen, gamesPerGen) {
  const weakest = (list) => list.reduce((a, b) => (b.rating < a.rating ? b : a));
  const drop = (h) => state.hall.splice(state.hall.indexOf(h), 1);
  for (const hero of heroes) {
    const best = pop.find((m) => m.genome.hero === hero);
    if (!best || best.games < gamesPerGen * 2 || state.hall.some((h) => h.genome.id === best.genome.id)) continue;
    state.hall.push({ genome: JSON.parse(JSON.stringify(best.genome)), rating: best.rating, games: 0, gen });
  }
  const ofRace = () => state.hall.filter((h) => h.genome.race === race);
  for (const hero of new Set(ofRace().map((h) => h.genome.hero))) {
    for (let l; (l = ofRace().filter((h) => h.genome.hero === hero)).length > HALL_PER_HERO; ) drop(weakest(l));
  }
  for (let l; (l = ofRace()).length > HALL_PER_RACE; ) drop(weakest(l));
}

/** Еволюція популяції раси, коли кожен бот зіграв досить */
function evolve(engine, state, race, rng, gamesPerGen) {
  const pop = state.pops[race];
  if (pop.some((m) => m.since < gamesPerGen)) return false;
  pop.sort((x, y) => y.rating - x.rating);
  const { perHero } = state.settings;
  const gen = ++state.gen[race];
  const heroes = nicheHeroes(engine, race, pop, rng);
  updateHall(state, race, pop, heroes, gen, gamesPerGen);
  if (race === "all" && gen % NEW_HERO_EVERY === 0) {
    const ids = engine.rules.heroesForRace(race).map(([id]) => id);
    heroes[heroes.length - 1] = newHero(ids, heroes, rng);
  }
  state.pops[race] = fillNiches(engine, race, pop, heroes, perHero, Math.ceil(perHero / 2), gen, rng);
  for (const m of state.pops[race]) m.since = 0;
  return true;
}

function saveState(file, state) {
  state.updated = new Date().toISOString();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

/** Захист від двох одночасних запусків (cron може запустити новий, поки старий ще грає) */
export function takeLock(file, staleMs) {
  const lock = `${file}.lock`;
  try {
    const st = fs.statSync(lock);
    const pid = Number(fs.readFileSync(lock, "utf8"));
    let alive = false;
    try {
      process.kill(pid, 0);
      alive = true;
    } catch {}
    if (alive && Date.now() - st.mtimeMs < staleMs) return null;
  } catch {}
  fs.writeFileSync(lock, String(process.pid));
  return () => {
    try {
      if (Number(fs.readFileSync(lock, "utf8")) === process.pid) fs.unlinkSync(lock);
    } catch {}
  };
}

export class Pool {
  constructor(n) {
    this.workers = [];
    this.idle = [];
    this.waiting = new Map();
    this.ready = Promise.all(
      Array.from({ length: n }, () => {
        const w = new Worker(path.join(HERE, "worker.mjs"));
        this.workers.push(w);
        return new Promise((resolve) => {
          w.on("message", (msg) => {
            if (msg.ready) {
              this.idle.push(w);
              return resolve();
            }
            const cb = this.waiting.get(msg.id);
            this.waiting.delete(msg.id);
            this.idle.push(w);
            cb?.(msg);
          });
          w.on("error", (e) => print("worker error", e));
        });
      })
    );
    this.nextId = 1;
  }
  run(job) {
    const w = this.idle.pop();
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      w.postMessage({ ...job, id });
    });
  }
  close() {
    for (const w of this.workers) w.terminate();
  }
}

export async function train(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const matchSettings = settingsFromArgs(args);
  const file = path.resolve(args.state || path.join(HERE, "..", "bots-data", "state.json"));
  const minutes = args.minutes !== undefined ? (+args.minutes > 0 ? +args.minutes : Infinity) : args.matches ? Infinity : 4;
  const maxMatches = args.matches ? +args.matches : Infinity;
  const workers = Math.max(1, Math.min(+(args.workers || 1), os.cpus().length));
  const rest = Math.max(0, Math.min(0.9, +(args.rest || 0)));
  const quiet = !!args.quiet;
  const log = (...m) => !quiet && print(...m);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  const release = takeLock(file, Number.isFinite(minutes) ? Math.max(10, minutes * 3) * 60 * 1000 : 7 * 24 * 3600 * 1000);
  if (!release) {
    log("Інший запуск навчання ще працює - виходжу.");
    return null;
  }
  try {
    const engine = await loadEngine();
    let state;
    if (fs.existsSync(file)) {
      state = JSON.parse(fs.readFileSync(file, "utf8"));
    } else {
      const races = args.races ? String(args.races).split(",") : null;
      state = newState(engine, { perHero: Math.max(1, Math.floor(+args["per-hero"] || 2)), settings: matchSettings, races }, mulberry32(Date.now() & 0x7fffffff));
      log(`Новий стан: ${state.settings.races.length} рас, по ${state.settings.perHero} боти на героя.`);
    }
    Object.assign(state.settings, matchSettings);
    upgradePops(engine, state);
    engine.applyOverlay(state.overlay);
    const rng = mulberry32((state.seed + state.matches * 7919) >>> 0);
    const gamesPerGen = +(args["games-per-gen"] || 6);
    const tuneEvery = +(args["tune-every"] || 600);
    const pool = workers > 1 ? new Pool(workers) : null;
    if (pool) await pool.ready;

    const started = Date.now();
    const deadline = started + minutes * 60 * 1000;
    let played = 0;
    let lastSave = Date.now();
    const runInfo = { at: new Date().toISOString(), matches: 0, seconds: 0, workers };

    const handle = (pair, result) => {
      const total = result.score[0] + result.score[1];
      const s = total ? result.score[0] / total : 0.5;
      const exp = eloExpected(pair.a.rating, pair.b.rating);
      pair.a.rating += ELO_K * (s - exp);
      pair.b.rating += ELO_K * (1 - s - (1 - exp));
      for (const [m, v] of [
        [pair.a, s],
        [pair.b, 1 - s],
      ]) {
        m.games++;
        m.since = (m.since || 0) + 1;
        m.score = (m.score || 0) + v;
      }
      recordStats(state.stats, result, s, !pair.fromHall);
      state.matches++;
      played++;
      runInfo.matches++;
      for (const race of state.settings.races) evolve(engine, state, race, rng, gamesPerGen);
      if (args.tune && state.matches - state.tune.last >= tuneEvery) {
        const tuneOpts = {};
        if (args["tune-step"]) tuneOpts.maxStep = +args["tune-step"];
        if (args["tune-race-rate"]) tuneOpts.raceRate = +args["tune-race-rate"];
        const { overlay, changes } = tuneStep(engine, state, tuneOpts);
        state.tune.last = state.matches;
        state.overlay = overlay;
        state.overlayVersion++;
        engine.applyOverlay(state.overlay);
        if (changes.length) {
          const wr = Object.fromEntries(
            Object.entries(state.stats.races).map(([r, v]) => [r, Math.round((v.w / Math.max(1e-9, v.g)) * 1000) / 10])
          );
          const r2 = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, Math.round(v * 1000) / 1000]));
          state.tune.history.push({
            at: state.matches,
            time: new Date().toISOString(),
            raceWinrate: wr,
            factors: { raceFactor: r2(overlay.raceFactor), unitFactor: r2(overlay.unitFactor), spellFactor: r2(overlay.spellFactor), strength: r2(overlay.strength) },
            changes,
          });
          if (state.tune.history.length > 200) state.tune.history.shift();
          log(`Баланс: змінено ${changes.length} цін (матч ${state.matches}).`);
        }
      }
      if (Date.now() - lastSave > 60000) {
        saveState(file, state);
        lastSave = Date.now();
      }
    };

    const nextJob = () => {
      const pair = pickPair(state, rng);
      const swap = rng() < 0.5;
      const seed = hashString(`${state.seed}:${state.matches}:${played}:${pair.a.genome.id}:${pair.b.genome.id}`) ^ Math.floor(rng() * 2 ** 31);
      // сторона поля випадкова: A не завжди зліва
      const settings = nextMatchSettings(state.settings, rng);
      const { lo, hi } = roundsOf(settings);
      const rounds = hi > lo ? lo + Math.floor(rng() * (hi - lo + 1)) : lo;
      return { pair, swap, job: { a: swap ? pair.b.genome : pair.a.genome, b: swap ? pair.a.genome : pair.b.genome, opts: { ...matchOpts(settings), seed, rounds } } };
    };
    const unswap = (result, swap) =>
      swap ? { ...result, score: [result.score[1], result.score[0]], players: [result.players[1], result.players[0]] } : result;

    // globalThis.__botsStop - м'яка зупинка (Ctrl+C у bots/local-train.mjs): дограти поточні матчі і зберегти
    const more = () => !globalThis.__botsStop && Date.now() < deadline && played < maxMatches;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    if (!pool) {
      while (more()) {
        const t0 = Date.now();
        const { pair, swap, job } = nextJob();
        const result = await playMatch(engine, job.a, job.b, job.opts);
        handle(pair, unswap(result, swap));
        if (rest > 0) await sleep(((Date.now() - t0) * rest) / (1 - rest));
      }
    } else {
      const inflight = new Set();
      const launch = () => {
        const { pair, swap, job } = nextJob();
        const p = pool
          .run({ ...job, overlay: state.overlay, overlayVersion: state.overlayVersion })
          .then((msg) => {
            inflight.delete(p);
            if (msg.error) log("Помилка матчу:", msg.error);
            // пара могла вже вибути з популяції через еволюцію - рейтинги однаково оновлюються на об'єктах
            else handle(pair, unswap(msg.result, swap));
          });
        inflight.add(p);
      };
      while (more() || inflight.size) {
        while (more() && inflight.size < workers && played + inflight.size < maxMatches) launch();
        if (inflight.size) await Promise.race(inflight);
      }
      pool.close();
    }
    runInfo.seconds = Math.round((Date.now() - started) / 1000);
    state.runs.push(runInfo);
    if (state.runs.length > 500) state.runs.shift();
    saveState(file, state);
    log(`Зіграно ${played} матчів за ${runInfo.seconds} с. Усього: ${state.matches}.`);
    return state;
  } finally {
    release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  train().then(
    () => process.exit(0),
    (e) => {
      console.error = console.error || (() => {});
      process.stderr.write(String(e?.stack || e) + "\n");
      process.exit(1);
    }
  );
}
