#!/usr/bin/env node
/**
 * Перевірка, що навчання на кількох ядрах дає ті самі бої, що й на одному.
 *
 * 1. Бої: N випадкових армій (з героями, закляттями, групами - генератор тесту розсинхрону)
 *    рахуються в одному потоці по черзі, потім у W потоках у перемішаному порядку. Для кожного бою
 *    порівнюється відбиток усього ходу бою (стан кожного юніта кожні 12 тіків і в кінці).
 * 2. Матчі: M повних матчів ботів (покупки, розстановка, герої, раунди) так само.
 * --save файл - записати відбитки як еталон; --golden файл - порівняти з еталоном (наприклад, після
 * оптимізації рушія: будь-яка розбіжність означає, що оптимізація змінила бій).
 *
 *   node bots/check-determinism.mjs [--battles 3000] [--matches 60] [--workers 4] [--save f] [--golden f]
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { loadEngine, silenceGameLogs, mulberry32, hashText } from "./engine.mjs";
import { randomGenome } from "./bot.mjs";
import { playMatch } from "./match.mjs";
import { parseArgs, Pool } from "./train.mjs";

const { print } = silenceGameLogs();

const matchDigest = (r) => hashText(JSON.stringify({ score: r.score, rounds: r.rounds.map((x) => [x.winner, x.ticks, x.alive]), players: r.players.map((p) => [p.spent, p.army]) }));

export async function check(argv) {
  const args = parseArgs(argv);
  const nBattles = +(args.battles ?? 3000);
  const nMatches = +(args.matches ?? 60);
  const workers = Math.max(2, Math.min(+(args.workers || os.cpus().length), os.cpus().length));
  const engine = await loadEngine();
  const { generateBattle } = await import("../debug/desyncTest.js");

  const battles = [];
  for (let i = 0; i < nBattles; i++) {
    const b = generateBattle(1000 + i, engine.shared.ctx, engine.cl, engine.rules);
    battles.push({ id: `b${i}`, kind: "battle", p1: b.p1, p2: b.p2, opts: { maxSeconds: 120, digest: true } });
  }
  const rng = mulberry32(77);
  const matches = [];
  for (let i = 0; i < nMatches; i++) {
    const races = engine.races;
    const a = randomGenome(engine, races[i % races.length], rng);
    const b = randomGenome(engine, races[(i * 7 + 3) % races.length], rng);
    matches.push({ id: `m${i}`, a, b, opts: { seed: 500 + i, rounds: 8 + (i % 9), expectRounds: 12 } });
  }

  // 1 потік, по черзі
  const t0 = Date.now();
  const single = {};
  for (const j of battles) single[j.id] = (await engine.runBattle(j.p1, j.p2, j.opts)).digest;
  for (const j of matches) single[j.id] = matchDigest(await playMatch(engine, j.a, j.b, j.opts));
  const tSingle = (Date.now() - t0) / 1000;

  // W потоків, перемішаний порядок
  const t1 = Date.now();
  const multi = {};
  const pool = new Pool(workers);
  await pool.ready;
  const queue = [...battles, ...matches];
  for (let i = queue.length - 1; i > 0; i--) {
    const k = Math.floor(rng() * (i + 1));
    [queue[i], queue[k]] = [queue[k], queue[i]];
  }
  const inflight = new Set();
  while (queue.length || inflight.size) {
    while (queue.length && inflight.size < workers) {
      const j = queue.shift();
      const p = pool.run(j.kind === "battle" ? j : { a: j.a, b: j.b, opts: j.opts }).then((msg) => {
        inflight.delete(p);
        multi[j.id] = msg.error ? `error: ${msg.error}` : j.kind === "battle" ? msg.result.digest : matchDigest(msg.result);
      });
      inflight.add(p);
    }
    await Promise.race(inflight);
  }
  pool.close();
  const tMulti = (Date.now() - t1) / 1000;

  const ids = [...battles, ...matches].map((j) => j.id);
  const diff = ids.filter((id) => single[id] !== multi[id]);
  let golden = null;
  let goldenDiff = [];
  if (args.golden) {
    golden = JSON.parse(fs.readFileSync(args.golden, "utf8"));
    goldenDiff = ids.filter((id) => golden[id] !== undefined && golden[id] !== single[id]);
  }
  if (args.save) fs.writeFileSync(args.save, JSON.stringify(single));
  return { battles: nBattles, matches: nMatches, workers, diff, goldenDiff, golden: !!golden, tSingle, tMulti };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = await check(process.argv.slice(2));
  print(`Боїв: ${r.battles}, матчів: ${r.matches}; 1 потік ${r.tSingle.toFixed(0)} с, ${r.workers} потоків ${r.tMulti.toFixed(0)} с.`);
  print(r.diff.length ? `РОЗБІЖНОСТІ між 1 і ${r.workers} потоками: ${r.diff.length} (${r.diff.slice(0, 10).join(", ")})` : `1 потік і ${r.workers} потоків: усі відбитки однакові.`);
  if (r.golden) print(r.goldenDiff.length ? `РОЗБІЖНОСТІ з еталоном: ${r.goldenDiff.length} (${r.goldenDiff.slice(0, 10).join(", ")})` : "З еталоном: усі відбитки однакові.");
  process.exit(r.diff.length || r.goldenDiff.length ? 1 : 0);
}
