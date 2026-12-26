#!/usr/bin/env node
/**
 * Перевірка навчання і балансу на фіксованих ботах (нічого не навчає і не змінює).
 *
 *   node bots/eval.mjs --state bots-data/state.json [--balance none|state|файл] [--pairs 24] [--top 3] [--workers 4]
 *
 * 1. Раси: найкращі --top боти кожної раси грають з ботами кожної іншої раси (--pairs матчів на пару рас,
 *    сторони поля по черзі). Вихід - вінрейт рас і розкид між найсильнішою і найслабшою.
 * 2. Навчання: найкращий бот кожної раси проти випадкових (ненавчених) ботів тієї ж раси.
 * --balance none - початкові ціни гри, state - ціни зі стану навчання, або шлях до balance.json.
 * --apply-race K: за результатом поправити множники цін рас у стані (K - сила поправки, 0,5 = половина
 *   відхилення: раса з 60% дорожчає на ~5%). Точніше за поточну статистику навчання, бо тут сотні
 *   матчів на расу між найкращими ботами.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { loadEngine, silenceGameLogs, mulberry32, hashString } from "./engine.mjs";
import { randomGenome } from "../game/bot/bot.js";
import { playMatch } from "./match.mjs";
import { settingsFromArgs, roundsOf, matchOpts } from "./settings.mjs";
import { parseArgs, Pool } from "./train.mjs";

const { print } = silenceGameLogs();

export async function evaluate(argv) {
  const args = parseArgs(argv);
  const state = JSON.parse(fs.readFileSync(path.resolve(args.state), "utf8"));
  const engine = await loadEngine();
  let overlay = { costs: {} };
  if (!args.balance || args.balance === "state") overlay = state.overlay || overlay;
  else if (args.balance !== "none") overlay = JSON.parse(fs.readFileSync(args.balance, "utf8"));
  engine.applyOverlay(overlay);
  const top = +(args.top || 3);
  const pairs = +(args.pairs || 24);
  const workers = Math.max(1, Math.min(+(args.workers || 1), os.cpus().length));
  const settings = { ...state.settings, ...settingsFromArgs(args) };
  const { lo, hi } = roundsOf(settings);
  const opts = matchOpts(settings);
  const races = state.settings.races.filter((r) => r !== "all");
  const best = Object.fromEntries(
    races.map((r) => [r, [...state.pops[r]].sort((a, b) => b.rating - a.rating).slice(0, top).map((m) => m.genome)])
  );
  const rng = mulberry32(hashString(String(args.seed || "eval")));
  const jobs = [];
  for (let i = 0; i < races.length; i++) {
    for (let j = i + 1; j < races.length; j++) {
      for (let k = 0; k < pairs; k++) {
        const a = best[races[i]][k % top];
        const b = best[races[j]][Math.floor(k / top) % top];
        const rounds = hi > lo ? lo + Math.floor(rng() * (hi - lo + 1)) : lo;
        const swap = k % 2 === 1;
        jobs.push({ ra: races[i], rb: races[j], swap, a: swap ? b : a, b: swap ? a : b, opts: { ...opts, seed: Math.floor(rng() * 2 ** 31), rounds } });
      }
    }
  }
  // навчені проти випадкових
  for (const r of races) {
    for (let k = 0; k < Math.max(6, Math.round(pairs / 2)); k++) {
      const rand = randomGenome(engine, r, rng);
      const swap = k % 2 === 1;
      const a = best[r][0];
      jobs.push({ learn: r, swap, a: swap ? rand : a, b: swap ? a : rand, opts: { ...opts, seed: Math.floor(rng() * 2 ** 31), rounds: lo } });
    }
  }

  const results = [];
  const pool = workers > 1 ? new Pool(workers) : null;
  if (pool) await pool.ready;
  if (pool) {
    const queue = [...jobs];
    const inflight = new Set();
    while (queue.length || inflight.size) {
      while (queue.length && inflight.size < workers) {
        const job = queue.shift();
        const p = pool.run({ a: job.a, b: job.b, opts: job.opts, overlay, overlayVersion: 1 }).then((msg) => {
          inflight.delete(p);
          if (!msg.error) results.push({ job, res: msg.result });
        });
        inflight.add(p);
      }
      await Promise.race(inflight);
    }
    pool.close();
  } else {
    for (const job of jobs) results.push({ job, res: await playMatch(engine, job.a, job.b, job.opts) });
  }

  const race = {};
  const matrix = {};
  const learn = {};
  for (const { job, res } of results) {
    const total = res.score[0] + res.score[1];
    let s = total ? res.score[0] / total : 0.5; // частка раундів лівого гравця
    if (job.swap) s = 1 - s; // тепер - частка гравця "a" в job (раса ra / навчений бот)
    if (job.learn) {
      (learn[job.learn] ||= { g: 0, w: 0 }).g++;
      learn[job.learn].w += s;
      continue;
    }
    for (const [r, v] of [
      [job.ra, s],
      [job.rb, 1 - s],
    ]) {
      (race[r] ||= { g: 0, w: 0 }).g++;
      race[r].w += v;
    }
    const key = `${job.ra}|${job.rb}`;
    (matrix[key] ||= { g: 0, w: 0 }).g++;
    matrix[key].w += s;
  }
  const rows = Object.entries(race)
    .map(([r, v]) => ({ race: r, winrate: v.w / v.g, games: v.g }))
    .sort((a, b) => b.winrate - a.winrate);
  const spread = rows[0].winrate - rows[rows.length - 1].winrate;
  const sd = Math.sqrt(rows.reduce((s, r) => s + (r.winrate - 0.5) ** 2, 0) / rows.length);
  const learnRows = Object.entries(learn).map(([r, v]) => ({ race: r, winrate: v.w / v.g, games: v.g }));
  return { balance: args.balance || "state", rows, spread, sd, learnRows, matrix };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const out = await evaluate(process.argv.slice(2));
  print(`Ціни: ${out.balance}`);
  print(`Раса         вінрейт`);
  for (const r of out.rows) print(`${r.race.padEnd(12)} ${Math.round(r.winrate * 100)}%  (${r.games})`);
  print(`Розкид: ${Math.round(out.spread * 100)} в.п., відхилення від 50%: ${(out.sd * 100).toFixed(1)} в.п.`);
  print(`Навчений бот проти випадкових: ${out.learnRows.map((r) => `${r.race} ${Math.round(r.winrate * 100)}%`).join(", ")}`);
  if (args.json) fs.writeFileSync(args.json, JSON.stringify(out, null, 2));
  if (args["apply-race"]) {
    const { deriveCosts } = await import("./balance.mjs");
    const engine = await loadEngine();
    const file = path.resolve(args.state);
    const state = JSON.parse(fs.readFileSync(file, "utf8"));
    const k = +args["apply-race"];
    state.overlay ||= {};
    state.overlay.raceFactor ||= {};
    for (const r of out.rows) {
      const f = (state.overlay.raceFactor[r.race] ?? 1) * Math.exp(k * (r.winrate - 0.5));
      state.overlay.raceFactor[r.race] = Math.max(0.8, Math.min(1.25, f));
    }
    Object.assign(state.overlay, deriveCosts(engine, state.overlay));
    state.overlayVersion = (state.overlayVersion || 0) + 1;
    if (state.tune) state.tune.last = state.matches;
    fs.writeFileSync(file, JSON.stringify(state));
    print(`Множники рас: ${Object.entries(state.overlay.raceFactor).map(([r, f]) => `${r} ${f.toFixed(3)}`).join(", ")}`);
  }
  process.exit(0);
}
