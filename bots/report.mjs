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
import { describeSettings } from "./settings.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const pct = (v) => `${Math.round(v * 100)}%`;

/** Слабкі місця гри за статистикою самогри (те, що варто виправити або вже виправляється) */
export function diagnose(engine, state) {
  const st = state.stats;
  const out = [];
  const races = Object.entries(st.races).map(([r, v]) => ({ r, wr: v.w / Math.max(1e-9, v.g) }));
  races.sort((a, b) => b.wr - a.wr);
  if (races.length > 1 && races[0].wr - races[races.length - 1].wr > 0.1) {
    out.push(`Раси нерівні: ${races[0].r} ${pct(races[0].wr)} проти ${races[races.length - 1].r} ${pct(races[races.length - 1].wr)}.`);
  }
  const hard = Object.entries(st.matchups)
    .map(([k, v]) => ({ k, wr: v.w / Math.max(1e-9, v.g), g: v.g }))
    .filter((x) => x.g >= 20 && Math.abs(x.wr - 0.5) > 0.17)
    .sort((a, b) => Math.abs(b.wr - 0.5) - Math.abs(a.wr - 0.5));
  for (const m of hard.slice(0, 5)) {
    const [a, b] = m.k.split("|");
    out.push(`Перекіс у парі рас: ${a} проти ${b} виграє ${pct(m.wr)} раундів.`);
  }
  // юніти без ніші
  for (const race of engine.races) {
    const keys = (engine.byRace[race] || []).filter((k) => engine.units[k]);
    const gold = keys.reduce((s, k) => s + (st.units[k]?.win || 0) + (st.units[k]?.lose || 0), 0);
    if (!gold) continue;
    const share = (k) => ((st.units[k]?.win || 0) + (st.units[k]?.lose || 0)) / gold;
    const unused = keys.filter((k) => share(k) < 0.01);
    if (unused.length) out.push(`${race}: майже не купують ${unused.join(", ")}.`);
    // 2 рівень, який не беруть, хоча 1 рівень беруть
    const weakL2 = keys.filter((k) => {
      const u = engine.units[k];
      return u.level === 1 && u.level2Key && share(k) > 0.08 && share(u.level2Key) < share(k) * 0.1;
    });
    if (weakL2.length) out.push(`${race}: 2 рівень майже не беруть (1 рівень беруть): ${weakL2.map((k) => `${k} → ${engine.units[k].level2Key}`).join(", ")}.`);
  }
  const strength = state.overlay?.strength || {};
  const up = Object.entries(strength).filter(([, f]) => f > 1.001);
  const down = Object.entries(strength).filter(([, f]) => f < 0.999);
  if (up.length) out.push(`Слабкі навіть за мінімальну ціну - посилено (здоров'я і шкода): ${up.map(([k, f]) => `${k} +${Math.round((f - 1) * 100)}%`).join(", ")}.`);
  if (down.length) out.push(`Сильні навіть за максимальну ціну - послаблено: ${down.map(([k, f]) => `${k} ${Math.round((f - 1) * 100)}%`).join(", ")}.`);
  // закляття
  const byLevel = {};
  for (const [id, sp] of Object.entries(engine.rules.spells)) (byLevel[sp.level] ||= []).push(id);
  const unusedSpells = [];
  for (const ids of Object.values(byLevel)) {
    const gold = ids.reduce((s, id) => s + (st.spells[id]?.win || 0) + (st.spells[id]?.lose || 0), 0);
    if (!gold) continue;
    for (const id of ids) if (((st.spells[id]?.win || 0) + (st.spells[id]?.lose || 0)) / gold < 0.02) unusedSpells.push(id);
  }
  if (unusedSpells.length) out.push(`Закляття, які майже не вчать: ${unusedSpells.join(", ")}.`);
  // герої всередині раси
  for (const race of engine.races) {
    const hs = engine.rules
      .heroesForRace(race)
      .map(([id]) => ({ id, ...(st.heroes[id] || { g: 0, w: 0 }) }))
      .filter((h) => h.g >= 15);
    if (hs.length < 2) continue;
    hs.sort((a, b) => b.w / b.g - a.w / a.g);
    const top = hs[0];
    const low = hs[hs.length - 1];
    if (top.w / top.g - low.w / low.g > 0.2) out.push(`${race}: герої нерівні - ${top.id} ${pct(top.w / top.g)}, ${low.id} ${pct(low.w / low.g)}.`);
    const never = engine.rules.heroesForRace(race).filter(([id]) => !(st.heroes[id]?.g >= 3)).map(([id]) => id);
    if (never.length) out.push(`${race}: героїв майже не обирають: ${never.join(", ")}.`);
  }
  if (st.firstRound?.n >= 50) {
    const p = st.firstRound.same / st.firstRound.n;
    if (p > 0.75) out.push(`Перший раунд вирішує матч у ${pct(p)} випадків: гра схильна до "сніжного кому".`);
  }
  if (st.timeouts / Math.max(1, st.rounds) > 0.05) out.push(`Забагато нічиїх за часом: ${pct(st.timeouts / st.rounds)} боїв.`);
  return out;
}

export function buildReport(engine, state) {
  const st = state.stats;
  const lines = [];
  const L = (s = "") => lines.push(s);
  const runs = state.runs || [];
  const secs = runs.reduce((s, r) => s + r.seconds, 0);
  L(`# Навчання ботів Stratega`);
  L();
  L(`Оновлено: ${state.updated}. Матчів: ${state.matches}, раундів: ${Math.round(st.rounds)}, час навчання: ${(secs / 3600).toFixed(1)} год.`);
  L(`Умови матчів: ${describeSettings(state.settings)}.`);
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

  const issues = diagnose(engine, state);
  L(`## Слабкі місця гри`);
  L();
  if (issues.length) for (const i of issues) L(`- ${i}`);
  else L(`Явних перекосів не знайдено.`);
  if (state.stats.firstRound?.n) L(`- Переможець першого раунду виграє матч у ${pct(state.stats.firstRound.same / state.stats.firstRound.n)} випадків.`);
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
      const base = engine.originalUnitCost[k];
      return { k, from: base, to: v, d: base ? v / base - 1 : 0 };
    })
    .filter((x) => x.from)
    .sort((a, b) => b.d - a.d);
  const cal = state.calibration;
  if (cal?.history?.length) {
    const h = cal.history;
    L(`## Калібрування цін за силою`);
    L();
    L(
      `Кожен юніт б'ється армією свого типу проти кожного тіру своєї раси і суміші всіх рас на рівне золото (ліміт ${cal.cap ?? 40}, бюджети ${cal.budgets.join(", ")}). ` +
        `Середнє відхилення сили від ціни: ${(h[0].avgDev * 100).toFixed(1)} в.п. на першій ітерації, ${(h[h.length - 1].avgDev * 100).toFixed(1)} в.п. на останній (${cal.at}).`
    );
    L();
  }
  const strength = Object.entries(state.overlay?.strength || {}).filter(([, f]) => Math.abs(f - 1) > 0.005);
  if (strength.length) {
    L(`## Сила юнітів (здоров'я і шкода), де однієї ціни замало`);
    L();
    L(strength.sort((a, b) => a[1] - b[1]).map(([k, f]) => `${k} ${f > 1 ? "+" : ""}${Math.round((f - 1) * 100)}%`).join(", "));
    L();
  }
  const rf = state.overlay?.raceFactor || {};
  if (Object.keys(rf).length) {
    L(`## Множники цін рас`);
    L();
    L(Object.entries(rf).map(([r, f]) => `${r} ${f >= 1 ? "+" : ""}${Math.round((f - 1) * 100)}%`).join(", "));
    L();
  }
  const sc = state.overlay?.spellCosts || {};
  if (Object.keys(sc).length) {
    L(`## Ціни вивчення заклять`);
    L();
    L(Object.entries(sc).map(([id, c]) => `${id} ${engine.originalSpellCosts[id]} → ${c}`).join(", "));
    L();
  }
  L(`## Ціни юнітів, підібрані навчанням (${changed.length} змін від початкових)`);
  L();
  if (changed.length) {
    L(`| Юніт | Було | Стало | Зміна |`);
    L(`|---|---|---|---|`);
    for (const c of changed) L(`| ${c.k} | ${c.from} | ${c.to} | ${c.d > 0 ? "+" : ""}${Math.round(c.d * 100)}% |`);
  }
  return lines.join("\n");
}

/** Звіт (report.md) і накладка балансу (balance.json) поруч із файлом стану */
export async function writeReportFiles(file, out = null) {
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  const engine = await loadEngine();
  engine.applyOverlay(state.overlay);
  const md = buildReport(engine, state);
  fs.writeFileSync(out || path.join(path.dirname(file), "report.md"), md + "\n");
  fs.writeFileSync(
    path.join(path.dirname(file), "balance.json"),
    JSON.stringify({ updated: state.updated, matches: state.matches, ...(state.overlay || {}) }, null, 2) + "\n"
  );
  return { md, state };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { print } = silenceGameLogs();
  const args = parseArgs(process.argv.slice(2));
  const file = path.resolve(args.state || path.join(HERE, "..", "bots-data", "state.json"));
  const { md } = await writeReportFiles(file, args.out ? path.resolve(args.out) : null);
  print(md);
  process.exit(0);
}
