#!/usr/bin/env node
/**
 * Звіт про навчання: вінрейти рас, найсильніші боти, мета (на кого витрачають золото),
 * зміни цін. Також зберігає накладку цін у balance.json поруч зі станом.
 *
 *   node bots/report.mjs [--state bots-data/state.json] [--out bots-data/report.md] [--json]
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadEngine, silenceGameLogs } from "./engine.mjs";
import { parseArgs } from "./train.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const pct = (v) => `${Math.round(v * 100)}%`;

export function buildReport(engine, state) {
  const st = state.stats;
  const lines = [];
  const L = (s = "") => lines.push(s);
  const runs = state.runs || [];
  const secs = runs.reduce((s, r) => s + r.seconds, 0);
  L(`# Навчання ботів Stratega`);
  L();
  L(`Оновлено: ${state.updated}. Матчів: ${state.matches}, раундів: ${Math.round(st.rounds)}, час навчання: ${(secs / 3600).toFixed(1)} год.`);
  L(`Поколінь: ${Object.entries(state.gen).map(([r, g]) => `${r} ${g}`).join(", ")}.`);
  L(`Бій триває в середньому ${(st.ticks / Math.max(1, st.rounds) / 36).toFixed(1)} с, нічиїх за часом ${pct(st.timeouts / Math.max(1, st.rounds))}.`);
  L();
  L(`## Вінрейт рас (останні матчі між різними расами)`);
  L();
  L(`| Раса | Вінрейт | Матчів |`);
  L(`|---|---|---|`);
  const raceRows = Object.entries(st.races)
    .map(([r, v]) => ({ r, wr: v.w / Math.max(1e-9, v.g), g: v.g }))
    .sort((a, b) => b.wr - a.wr);
  for (const x of raceRows) L(`| ${x.r} | ${pct(x.wr)} | ${Math.round(x.g)} |`);
  const spread = raceRows.length ? raceRows[0].wr - raceRows[raceRows.length - 1].wr : 0;
  L();
  L(`Розкид між найсильнішою і найслабшою расою: ${Math.round(spread * 100)} в.п.`);
  L();

  L(`## Найсильніші боти кожної раси`);
  L();
  for (const [race, pop] of Object.entries(state.pops)) {
    const best = [...pop].sort((a, b) => b.rating - a.rating)[0];
    if (!best) continue;
    const g = best.genome;
    const topUnits = Object.entries(g.pref)
      .filter(([k]) => engine.units[k])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k]) => k);
    const topSkills = Object.entries(g.skill).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
    const topSpells = Object.entries(g.spell).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k);
    L(
      `- **${race}**: рейтинг ${Math.round(best.rating)} (${best.games} ігор), герой ${g.hero}; любить ${topUnits.join(", ")}; навички ${topSkills.join(", ")}; закляття ${topSpells.join(", ")}.`
    );
  }
  L();

  L(`## На кого витрачають золото (частка золота раси, частка в арміях переможців)`);
  L();
  for (const race of [...engine.races, "war_machines"]) {
    const keys = (engine.byRace[race] || []).filter((k) => engine.units[k]);
    const gold = keys.reduce((s, k) => s + (st.units[k]?.win || 0) + (st.units[k]?.lose || 0), 0);
    if (!gold) continue;
    const rows = keys
      .map((k) => {
        const u = st.units[k] || { win: 0, lose: 0 };
        const t = u.win + u.lose;
        return { k, share: t / gold, win: t ? u.win / t : 0 };
      })
      .sort((a, b) => b.share - a.share);
    L(`- **${race}**: ${rows.slice(0, 6).map((r) => `${r.k} ${pct(r.share)} (${pct(r.win)})`).join(", ")}; рідко: ${rows.filter((r) => r.share < 0.02).map((r) => r.k).join(", ") || "-"}`);
  }
  const usedSpells = Object.entries(st.spells)
    .map(([k, v]) => ({ k, g: v.win + v.lose, w: v.win / Math.max(1e-9, v.win + v.lose) }))
    .sort((a, b) => b.g - a.g);
  L();
  L(`Закляття (за витраченим золотом): ${usedSpells.slice(0, 10).map((s) => `${s.k} (${pct(s.w)})`).join(", ")}.`);
  const skills = Object.entries(st.skills)
    .map(([k, v]) => ({ k, g: v.win + v.lose, w: v.win / Math.max(1e-9, v.win + v.lose) }))
    .sort((a, b) => b.g - a.g);
  L(`Навички героїв: ${skills.map((s) => `${s.k} (${pct(s.w)})`).join(", ")}.`);
  L();

  const costs = state.overlay?.costs || {};
  const changed = Object.entries(costs)
    .map(([k, v]) => {
      const info = engine.units[k];
      const base = info?.level === 2 ? engine.originalCosts[info.baseKey]?.l2 ?? info.cost : engine.originalCosts[k]?.cost;
      return { k, from: base, to: v, d: base ? v / base - 1 : 0 };
    })
    .filter((x) => x.from)
    .sort((a, b) => b.d - a.d);
  L(`## Ціни, підібрані навчанням (${changed.length} змін від початкових)`);
  L();
  if (changed.length) {
    L(`| Юніт | Було | Стало | Зміна |`);
    L(`|---|---|---|---|`);
    for (const c of changed) L(`| ${c.k} | ${c.from} | ${c.to} | ${c.d > 0 ? "+" : ""}${Math.round(c.d * 100)}% |`);
  }
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { print } = silenceGameLogs();
  const args = parseArgs(process.argv.slice(2));
  const file = path.resolve(args.state || path.join(HERE, "..", "bots-data", "state.json"));
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  const engine = await loadEngine();
  engine.applyOverlay(state.overlay);
  const md = buildReport(engine, state);
  const out = args.out ? path.resolve(args.out) : path.join(path.dirname(file), "report.md");
  fs.writeFileSync(out, md + "\n");
  fs.writeFileSync(
    path.join(path.dirname(file), "balance.json"),
    JSON.stringify({ updated: state.updated, matches: state.matches, costs: state.overlay?.costs || {} }, null, 2) + "\n"
  );
  print(md);
  process.exit(0);
}
