#!/usr/bin/env node
/**
 * Калібрування цін юнітів за їхньою реальною силою в бою.
 *
 * Кожен юніт б'ється армією зі свого типу проти випадкових армій з юнітів усіх рас на рівне
 * золото, з лімітом 40 юнітів, на трьох етапах гри (бюджет раннього, середнього і пізнього
 * раунду). Оцінка бою - не лише хто переміг, а й скільки вартості армії лишилось, тож шум менший.
 * Юніт, що в середньому сильніший за "поле", дорожчає; слабший - дешевшає. Після кожного
 * кроку поле перераховується з новими цінами, і так кілька ітерацій, поки ціни не стануть
 * відповідати силі.
 *
 * Ціна змінюється в межах 0,45-2 від початкової. Якщо юніту цього мало - змінюється його сила
 * (здоров'я і шкода разом, 0,8-1,3): так характеристики лишаються близькими до Heroes 3, а
 * рівновага досягається насамперед ціною. Бойові машини (намет, візок, баліста, катапульта)
 * тут не оцінюємо - вони працюють лише за спинами інших; їхню ціну підбирає самогра.
 *
 *   node bots/calibrate.mjs --state bots-data/state.json [--iterations 5] [--battles 18] [--workers 4] [--global]
 *
 * За замовчуванням сила юніта рахується відносно середнього по його расі: калібрування вирівнює
 * юнітів усередині раси, а рівновагу рас тримає множник раси з самогри. --global - відносно всього
 * поля (так відкалібровано початкові ціни).
 *
 * Результат пишеться в накладку стану (overlay.baseFactor і overlay.strength), гра не змінюється.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { loadEngine, silenceGameLogs, mulberry32, hashString } from "./engine.mjs";
import { randomGenome, newPlayer, armyData, placeUnit } from "./bot.mjs";
import { deriveCosts, niceRound } from "./balance.mjs";
import { parseArgs, Pool, takeLock } from "./train.mjs";

const { print } = silenceGameLogs();
const CAP = 40;
const PRICE_RANGE = [0.45, 2.0];
const STRENGTH_RANGE = [0.8, 1.3];

function formationGenome(engine, race) {
  const g = randomGenome(engine, race, mulberry32(7));
  Object.assign(g.g, { front: 0.25, back: 0.25, spreadY: 0.55, flank: 0, hunt: 0 });
  return g;
}

/** Армія з юнітів за списком ключів (по черзі, поки є золото й ліміт) */
function buildArmy(engine, keys, side, gold, rng) {
  const player = newPlayer(engine, formationGenome(engine, "castle"), side, { startingMoney: gold, maxUnitLimit: CAP, roundIncome: 0 });
  let spent = 0;
  let i = 0;
  let guard = 0;
  while (player.units.length < CAP && guard++ < 400) {
    const key = keys[i % keys.length];
    i++;
    const info = engine.units[key];
    if (!info || spent + info.cost > gold) {
      if (keys.length === 1 || guard > 200) break;
      continue;
    }
    const spot = placeUnit(engine, player, info, rng, null);
    if (!spot) break;
    player.units.push({ key, col: spot[0], row: spot[1] });
    spent += info.cost;
  }
  return { data: armyData(player), spent, count: player.units.length };
}

export async function calibrate(argv) {
  const args = parseArgs(argv);
  const file = path.resolve(args.state);
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  const engine = await loadEngine();
  const iterations = +(args.iterations || 5);
  const battles = +(args.battles || 18);
  const budgets = String(args.budgets || "900,2200,4000").split(",").map(Number);
  const workers = Math.max(1, Math.min(+(args.workers || 1), os.cpus().length));
  const rate = +(args.rate || 0.6);
  const overlay = JSON.parse(JSON.stringify(state.overlay || {}));
  overlay.baseFactor ||= {};
  overlay.strength ||= {};
  if (args.reset) {
    overlay.baseFactor = {};
    overlay.strength = {};
  }
  const pool = workers > 1 ? new Pool(workers) : null;
  if (pool) await pool.ready;
  const history = [];
  // лише ті, хто б'є сам і ходить: намет і візок - підтримка, а нерухомі машини (балісту,
  // катапульту) армією самих машин не оцінити - вони стоять за спинами інших; їх підбирає самогра
  const keysAll = Object.keys(engine.units).filter((k) => engine.units[k].attacks && !engine.units[k].stationary);

  for (let it = 0; it < iterations; it++) {
    if (globalThis.__botsStop) break;
    Object.assign(overlay, deriveCosts(engine, overlay));
    engine.applyOverlay(overlay);
    const field = Object.keys(engine.units).filter((k) => !["neutral", "war_machines"].includes(engine.units[k].race));
    const rng = mulberry32(hashString(`calib:${it}:${state.matches}`));
    const jobs = [];
    for (const key of keysAll) {
      const info = engine.units[key];
      // етапи гри, де юніта взагалі можна купити (бюджет не менший за його ціну)
      const usable = budgets.filter((b) => b >= info.cost);
      if (!usable.length) usable.push(Math.ceil(info.cost * 1.05));
      for (let k = 0; k < battles; k++) {
        const b = usable[k % usable.length];
        const side = k % 2 === 0 ? 1 : 2;
        const mono = buildArmy(engine, [key], side, b, rng);
        if (!mono.count) continue;
        // поле - випадкова мішанина юнітів усіх рас на те саме золото
        const mix = [];
        for (let j = 0; j < 60; j++) mix.push(field[Math.floor(rng() * field.length)]);
        const other = buildArmy(engine, mix, 3 - side, mono.spent, rng);
        jobs.push({ key, side, p1: side === 1 ? mono.data : other.data, p2: side === 1 ? other.data : mono.data, ratio: other.spent / mono.spent });
      }
    }
    const scores = {};
    const record = (job, res) => {
      const mine = job.side - 1;
      // 0..1: частка вартості, що лишилась у юніта, проти частки суперника
      const s = 0.5 + 0.5 * (res.valueLeft[mine] - res.valueLeft[1 - mine]);
      (scores[job.key] ||= []).push(s);
    };
    if (pool) {
      const queue = [...jobs];
      const inflight = new Set();
      while (queue.length || inflight.size) {
        if (globalThis.__botsStop) queue.length = 0;
        while (queue.length && inflight.size < workers) {
          const job = queue.shift();
          const p = pool
            .run({ kind: "battle", p1: job.p1, p2: job.p2, opts: { maxSeconds: 90 }, overlay, overlayVersion: 1000 + it })
            .then((msg) => {
              inflight.delete(p);
              if (!msg.error) record(job, msg.result);
            });
          inflight.add(p);
        }
        if (inflight.size) await Promise.race(inflight);
      }
    } else {
      for (const job of jobs) {
        if (globalThis.__botsStop) break;
        record(job, await engine.runBattle(job.p1, job.p2, { maxSeconds: 90 }));
      }
    }

    if (globalThis.__botsStop) break; // незавершену ітерацію не застосовуємо

    // Сила відносно своєї раси: калібрування вирівнює юнітів усередині раси, а рівновагу між расами
    // тримає множник раси (самогра). Без цього калібрування стирало б поправки рас.
    // На першому калібруванні (--global) - відносно всього поля, як для початкових цін.
    const raw = {};
    for (const [key, list] of Object.entries(scores)) raw[key] = list.reduce((a, b) => a + b, 0) / list.length;
    const raceMean = {};
    if (!args.global) {
      const acc = {};
      for (const [key, v] of Object.entries(raw)) {
        const r = engine.units[key].race;
        if (r === "neutral" || r === "war_machines") continue;
        (acc[r] ||= []).push(v);
      }
      for (const [r, list] of Object.entries(acc)) raceMean[r] = list.reduce((a, b) => a + b, 0) / list.length;
    }
    // оновлення цін (і сили, якщо ціна вже на межі)
    let moved = 0;
    let sumDev = 0;
    const values = {};
    for (const key of Object.keys(scores)) {
      const m = raceMean[engine.units[key].race];
      const v = m === undefined ? raw[key] : raw[key] - m + 0.5;
      values[key] = v;
      sumDev += Math.abs(v - 0.5);
      const l = Math.max(-0.15, Math.min(0.15, rate * (v - 0.5) * 2));
      const bf = overlay.baseFactor[key] ?? 1;
      const next = Math.max(PRICE_RANGE[0], Math.min(PRICE_RANGE[1], bf * Math.exp(l)));
      // 2 рівень не може бути дешевшим за 1 рівень × 1,1: якщо він слабший за свою ціну,
      // ціною цього не виправити - він має стати сильнішим (покращення мусить бути покращенням)
      const info = engine.units[key];
      const capped = info.level === 2 && l < 0 && info.cost > niceRound(engine.originalUnitCost[key] * (overlay.raceFactor?.[info.race] ?? 1) * (overlay.unitFactor?.[key] ?? 1) * bf) * 1.02;
      const stuck = capped || (l > 0 && bf >= PRICE_RANGE[1] * 0.99) || (l < 0 && bf <= PRICE_RANGE[0] * 1.01);
      // ціна 2 рівня впирається в 1 рівень - множник ціни не знижуємо далі, міняємо силу
      overlay.baseFactor[key] = capped ? bf : next;
      if (stuck) {
        const s = overlay.strength[key] ?? 1;
        // сильний за максимальну ціну - слабшає, слабкий за мінімальну - сильнішає
        overlay.strength[key] = Math.max(STRENGTH_RANGE[0], Math.min(STRENGTH_RANGE[1], s * Math.exp(-l * 0.6)));
      }
      if (Math.abs(l) > 0.02) moved++;
    }
    const avgDev = sumDev / Math.max(1, Object.keys(scores).length);
    history.push({ it, battles: jobs.length, avgDev, moved, values });
    print(`Ітерація ${it + 1}/${iterations}: ${jobs.length} боїв, середнє відхилення сили від ціни ${(avgDev * 100).toFixed(1)} в.п., змінено ${moved} цін`);
  }
  if (pool) pool.close();
  Object.assign(overlay, deriveCosts(engine, overlay));
  state.overlay = overlay;
  state.overlayVersion = (state.overlayVersion || 0) + 1;
  // статистика рас зібрана за старими цінами: наступний крок самогри - лише після свіжих матчів
  if (state.tune) state.tune.last = state.matches;
  const prevCal = args.reset ? null : state.calibration;
  const hist = [...(prevCal?.history || []), ...history.map((h) => ({ at: new Date().toISOString(), avgDev: h.avgDev, moved: h.moved, battles: h.battles }))].slice(-200);
  state.calibration = {
    at: new Date().toISOString(),
    budgets,
    history: hist,
    values: history[history.length - 1]?.values,
    firstValues: prevCal?.firstValues || history[0]?.values,
  };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
  return state;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  // той самий замок, що в навчання: обидва пишуть один файл стану
  const release = takeLock(path.resolve(args.state), 60 * 60 * 1000);
  if (!release) {
    print("Навчання ще працює - калібрування пропущено.");
    process.exit(0);
  }
  try {
    await calibrate(process.argv.slice(2));
  } finally {
    release();
  }
  process.exit(0);
}
