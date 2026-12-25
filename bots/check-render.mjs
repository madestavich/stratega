#!/usr/bin/env node
/**
 * Чи збігається бій у грі (з рендером, з будь-якою частотою кадрів) з боєм навчання.
 *
 * Навчання крутить бій без малювання рівними кадрами (bots/engine.mjs). Тут той самий бій крутиться
 * так, як у браузері крутить GameManager.loop: кадр за кадром advanceSimulation з реальною тривалістю
 * кадру, після кожного кадру - рендер (objectManager.renderAll і spellManager.render, які в браузері
 * малюють юнітів, ефекти, снаряди й закляття); performance.now() іде разом з кадрами, як у браузері.
 * Канвас - заглушка (пікселі не малюються), але весь код малювання виконується, тож якби він щось
 * змінював у бою, відбитки розійшлися б. Профілі кадрів: 30, 60, 144 FPS, рвані кадри, зависання
 * вкладки на 3 с; пауза перед боєм 0-3 с (мережеві очікування); бій з боку творця і з боку гостя.
 *
 *   node bots/check-render.mjs [--battles 600]
 */
import path from "path";
import { fileURLToPath } from "url";
import { loadEngine, silenceGameLogs, mulberry32, newDigest, digestTick, digestEnd } from "./engine.mjs";
import { parseArgs } from "./train.mjs";

const { print } = silenceGameLogs();

const PROFILES = {
  fps30: () => () => 1000 / 30,
  fps60: () => () => 1000 / 60,
  fps144: () => () => 1000 / 144,
  jittery: (rng) => () => {
    const r = rng();
    if (r < 0.05) return 150 + Math.floor(rng() * 251);
    if (r < 0.3) return 30 + Math.floor(rng() * 41);
    return 8 + Math.floor(rng() * 18);
  },
  // вкладка у фоні: кадрів немає по 3 с, потім один довгий кадр (гра обрізає його до 200 мс)
  stalls: (rng) => () => (rng() < 0.01 ? 3000 : 1000 / 60),
};

let fakeNow = 0;
Object.defineProperty(globalThis, "performance", { value: { now: () => fakeNow }, configurable: true, writable: true });

let renderCalls = 0;
async function browserLikeBattle(engine, battle, { isCreator, profile, preBattleMs, maxSeconds = 120, sanity = false }) {
  await new Promise((r) => setImmediate(r)); // як у браузері: фонові завантаження встигають завершитись
  const { resetBattleClock, resetUnitsForBattle, advanceSimulation } = await import("../game/battleSimulation.js");
  const w = new engine.SimWorld(engine.shared, isCreator);
  await w.load(battle);
  const ctx = engine.shared.ctx;
  const maxTicks = maxSeconds * 36;
  const frame = profile;
  let frames = 0;
  const render = () => {
    renderCalls++;
    // --sanity: навмисна зміна стану з рендера, щоб показати, що перевірка таке ловить
    if (sanity && ++frames === 400 && w.objectManager.objects[0]) w.objectManager.objects[0].health -= 0.01;
    w.objectManager.renderAll();
    if (w.isBattleInProgress && w.spellManager) w.spellManager.render(ctx);
  };
  // до бою: цикл крутиться на паузі (анімації), рендер щокадру
  w.isBattleInProgress = true;
  let waited = 0;
  while (waited < preBattleMs) {
    const dt = frame();
    waited += dt;
    fakeNow += dt;
    advanceSimulation(w, dt);
    render();
  }
  // startGame
  resetBattleClock(w);
  w.isPaused = false;
  resetUnitsForBattle(w.objectManager);
  w.spellManager.startBattle();
  w.perkSystem.startBattle();
  const dig = newDigest();
  let finished = false;
  let stopped = false;
  w.afterTick = () => {
    if (finished) return;
    if (w.outcome) finished = true;
    w.tick++;
    digestTick(dig, w, maxTicks);
    if (w.tick >= maxTicks) {
      stopped = true;
      w.isRunning = false;
    }
  };
  while (!stopped && !w.outcome && w.tick < maxTicks) {
    const dt = frame();
    fakeNow += dt;
    advanceSimulation(w, dt);
    render();
  }
  w.spellManager?.stopBattle?.();
  return digestEnd(dig, w);
}

export async function checkRender(argv) {
  const args = parseArgs(argv);
  const n = +(args.battles ?? 600);
  const engine = await loadEngine();
  const { generateBattle } = await import("../debug/desyncTest.js");
  const names = Object.keys(PROFILES);
  const stats = Object.fromEntries(names.map((p) => [p, { n: 0, diff: 0, ids: [] }]));
  const t0 = Date.now();
  for (let i = 0; i < n; i++) {
    const b = generateBattle(1000 + i, engine.shared.ctx, engine.cl, engine.rules);
    const battle = { p1: b.p1, p2: b.p2 };
    const ref = (await engine.runBattle(b.p1, b.p2, { maxSeconds: 120, digest: true })).digest;
    const rng = mulberry32(31 + i);
    // кожен бій - у двох профілях кадрів, по черзі з боку творця і гостя
    if (args.heap && (i === 20 || i === 60)) {
      global.gc?.();
      (await import("v8")).writeHeapSnapshot(`/tmp/r${i}.heapsnapshot`);
    }
    for (const name of [names[i % names.length], names[(i + 2) % names.length]]) {
      const isCreator = rng() < 0.5;
      const got = await browserLikeBattle(engine, battle, { isCreator, profile: PROFILES[name](rng), preBattleMs: Math.floor(rng() * 3000), sanity: !!args.sanity });
      const s = stats[name];
      s.n++;
      if (got !== ref) {
        s.diff++;
        if (s.ids.length < 10) s.ids.push(`${i}${isCreator ? "" : "g"}`);
      }
    }
  }
  return { n, stats, seconds: (Date.now() - t0) / 1000, renderCalls };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await checkRender(process.argv.slice(2));
  print(`Боїв: ${r.n} (кожен у 2 профілях кадрів, з рендером: ${r.renderCalls} кадрів намальовано), ${r.seconds.toFixed(0)} с.`);
  let bad = 0;
  for (const [name, s] of Object.entries(r.stats)) {
    bad += s.diff;
    print(`${name.padEnd(8)} ${s.n} боїв: ${s.diff ? `РОЗБІЖНОСТЕЙ ${s.diff} (${s.ids.join(", ")})` : "усі як у навчанні"}`);
  }
  process.exit(bad ? 1 : 0);
}
