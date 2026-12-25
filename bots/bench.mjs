#!/usr/bin/env node
/**
 * Швидкість навчання на цьому комп'ютері: скільки матчів за годину на одне ядро і на всі.
 *
 *   node bots/bench.mjs [--rounds 40] [--matches 12] [--workers усі]
 *
 * Матчі - між навченими ботами (bots/seed-state.json), тож армії реалістичні; раунди задаються.
 */
import os from "os";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadEngine, silenceGameLogs, mulberry32, ROOT } from "./engine.mjs";
import { playMatch } from "./match.mjs";
import { parseArgs, Pool } from "./train.mjs";

const { print } = silenceGameLogs();
const args = parseArgs(process.argv.slice(2));
const rounds = +(args.rounds || 40);
const nMatches = +(args.matches || 12);
const workers = Math.max(1, Math.min(+(args.workers || os.cpus().length), os.cpus().length));
const engine = await loadEngine();
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, "bots", "seed-state.json"), "utf8"));
const races = Object.keys(seed.pops).filter((r) => r !== "all");
const rng = mulberry32(3);
const best = (r) => [...seed.pops[r]].sort((a, b) => b.rating - a.rating)[Math.floor(rng() * 3)].genome;
const jobs = Array.from({ length: nMatches }, (_, i) => ({
  a: best(races[i % races.length]),
  b: best(races[(i + 4) % races.length]),
  opts: { seed: 900 + i, rounds, expectRounds: rounds },
}));

// 1 ядро
let t = Date.now();
let roundsPlayed = 0;
let battleSec = 0;
for (const j of jobs) {
  const r = await playMatch(engine, j.a, j.b, j.opts);
  roundsPlayed += r.rounds.length;
  battleSec += r.rounds.reduce((s, x) => s + x.ticks, 0) / 36;
}
const single = (Date.now() - t) / 1000;
print(`Матч ${rounds} раундів, ${nMatches} матчів на 1 ядрі: ${(single / nMatches).toFixed(2)} с на матч, ${Math.round((3600 * nMatches) / single)} матчів/год на ядро.`);
print(`Бій у середньому ${(battleSec / roundsPlayed).toFixed(1)} с ігрового часу, рахується за ${((single / roundsPlayed) * 1000).toFixed(0)} мс (у ${((battleSec / single)).toFixed(0)} разів швидше за гру).`);

if (workers > 1) {
  const pool = new Pool(workers);
  await pool.ready;
  const many = Array.from({ length: Math.max(workers * 3, nMatches) }, (_, i) => jobs[i % jobs.length]);
  t = Date.now();
  const inflight = new Set();
  const queue = [...many];
  while (queue.length || inflight.size) {
    while (queue.length && inflight.size < workers) {
      const j = queue.shift();
      const p = pool.run(j).then(() => inflight.delete(p));
      inflight.add(p);
    }
    await Promise.race(inflight);
  }
  pool.close();
  const multi = (Date.now() - t) / 1000;
  const perHour = Math.round((3600 * many.length) / multi);
  print(`${workers} ядер: ${perHour} матчів/год (${Math.round(perHour / workers)} на ядро).`);
}
process.exit(0);
