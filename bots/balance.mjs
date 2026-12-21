/**
 * Підбір балансу за статистикою самогри.
 *
 * Важіль - ціни юнітів (1 і 2 рівня, бойових машин). Ціна - найчесніший важіль: не змінює,
 * як юніт виглядає й поводиться в бою, а лише скільки він коштує за свою силу.
 *
 * Сигнали (за останніми матчами, старі матчі важать менше):
 *  1. Раса виграє частіше за 50% - усі її юніти трохи дорожчають, і навпаки.
 *  2. Юніт, на якого найкращі боти витрачають набагато більше золота, ніж на середнього юніта
 *     раси, дорожчає; юніт, якого майже не купують, дешевшає. Мета - різноманітні армії.
 *  3. Юніт, гроші на якого частіше опиняються в армії переможця, ніж у середньому по расі,
 *     дорожчає (і навпаки).
 * Кожен крок змінює ціну не більше ніж на maxStep, а загалом ціна лишається в межах
 * [minMult, maxMult] від початкової. Ціни округлюються до 5.
 */

export const TUNE_DEFAULTS = {
  maxStep: 0.08,
  minMult: 0.5,
  maxMult: 2.0,
  raceRate: 0.6, // на скільки змінити ціни раси за кожен 1% відхилення вінрейту (0.6 => 1% -> 0.6%)
  popRate: 0.05,
  perfRate: 0.5,
  minRaceGames: 60,
};

const round5 = (v) => Math.max(5, Math.round(v / 5) * 5);

/**
 * state.stats: { races: {race: {g, w}}, units: {key: {win, lose}}, raceGold: {race: gold} }
 * Повертає { costs (нова накладка), changes: [{key, from, to, why}] }.
 */
export function tuneCosts(engine, state, opts = {}) {
  const o = { ...TUNE_DEFAULTS, ...opts };
  const costs = { ...(state.overlay?.costs || {}) };
  const st = state.stats;
  const changes = [];
  const races = engine.races;
  const orig = (key) => {
    const info = engine.units[key];
    const oc = engine.originalCosts[info.baseKey];
    return info.level === 2 ? oc.l2 ?? info.cost : oc.cost;
  };

  for (const race of races) {
    const rs = st.races[race];
    if (!rs || rs.g < o.minRaceGames) continue;
    const wr = rs.w / rs.g;
    const keys = (engine.byRace[race] || []).filter((k) => engine.units[k]);
    const raceGold = keys.reduce((s, k) => s + (st.units[k]?.win || 0) + (st.units[k]?.lose || 0), 0);
    if (raceGold <= 0) continue;
    const expectedShare = 1 / keys.length;
    // середня "частка перемог" золота раси
    const raceWin = keys.reduce((s, k) => s + (st.units[k]?.win || 0), 0) / raceGold;

    for (const key of keys) {
      const u = st.units[key] || { win: 0, lose: 0 };
      const gold = u.win + u.lose;
      const share = gold / raceGold;
      const why = [];
      let logF = 0;
      // 1. раса
      logF += o.raceRate * (wr - 0.5);
      if (Math.abs(wr - 0.5) > 0.02) why.push(`раса ${Math.round(wr * 100)}%`);
      // 2. популярність
      const ratio = (share + 0.002) / expectedShare;
      if (ratio > 2) {
        logF += o.popRate * Math.log(ratio / 2) * 2;
        why.push(`купують у ${ratio.toFixed(1)}× частіше за середнього`);
      } else if (ratio < 0.3) {
        logF += -o.popRate * Math.log(0.3 / ratio);
        why.push(ratio < 0.02 ? "майже не купують" : `купують у ${(1 / ratio).toFixed(1)}× рідше`);
      }
      // 3. результативність (тільки коли даних досить)
      const unitCost = engine.units[key].cost;
      if (gold > unitCost * 30) {
        const perf = u.win / gold - raceWin;
        logF += o.perfRate * perf;
        if (Math.abs(perf) > 0.04) why.push(`перемоги ${perf > 0 ? "+" : ""}${Math.round(perf * 100)}%`);
      }
      logF = Math.max(-o.maxStep, Math.min(o.maxStep, logF));
      const base = orig(key);
      const cur = costs[key] ?? base;
      let next = cur * Math.exp(logF);
      next = Math.max(base * o.minMult, Math.min(base * o.maxMult, next));
      next = round5(next);
      if (next !== cur) {
        costs[key] = next;
        changes.push({ key, from: cur, to: next, why: why.join(", ") });
      }
    }
  }
  // бойові машини - спільні для всіх рас: лише популярність
  const wm = (engine.byRace.war_machines || []).filter((k) => engine.units[k]);
  const raceGoldAll = Object.values(st.units).reduce((s, u) => s + u.win + u.lose, 0);
  for (const key of wm) {
    const u = st.units[key] || { win: 0, lose: 0 };
    const share = (u.win + u.lose) / Math.max(1, raceGoldAll);
    let logF = 0;
    let why = "";
    if (share < 0.002) {
      logF = -o.popRate;
      why = "майже не купують";
    } else if (share > 0.04) {
      logF = o.popRate * Math.log(share / 0.04) * 2;
      why = `${Math.round(share * 100)}% усього золота`;
    }
    logF = Math.max(-o.maxStep, Math.min(o.maxStep, logF));
    const base = engine.originalCosts[key].cost;
    const cur = costs[key] ?? base;
    const next = round5(Math.max(base * o.minMult, Math.min(base * o.maxMult, cur * Math.exp(logF))));
    if (next !== cur) {
      costs[key] = next;
      changes.push({ key, from: cur, to: next, why });
    }
  }
  // нейтральні юніти є лише в режимі "Всі раси": популярність і результативність там
  const allStats = st.unitsAll || {};
  const allGold = Object.values(allStats).reduce((s, u) => s + u.win + u.lose, 0);
  const allKeys = Object.keys(engine.units).filter((k) => engine.units[k].race !== "war_machines");
  if (allGold > 0) {
    const allWin = Object.values(allStats).reduce((s, u) => s + u.win, 0) / allGold;
    for (const key of engine.byRace.neutral || []) {
      if (!engine.units[key]) continue;
      const u = allStats[key] || { win: 0, lose: 0 };
      const gold = u.win + u.lose;
      const ratio = (gold / allGold + 0.0005) / (1 / allKeys.length);
      let logF = 0;
      const why = [];
      if (ratio > 2) {
        logF += o.popRate * Math.log(ratio / 2) * 2;
        why.push(`у режимі «Всі раси» купують у ${ratio.toFixed(1)}× частіше за середнього`);
      } else if (ratio < 0.3) {
        logF -= o.popRate * Math.log(0.3 / ratio);
        why.push("у режимі «Всі раси» майже не купують");
      }
      if (gold > engine.units[key].cost * 30) {
        const perf = u.win / gold - allWin;
        logF += o.perfRate * perf;
        if (Math.abs(perf) > 0.04) why.push(`перемоги ${perf > 0 ? "+" : ""}${Math.round(perf * 100)}%`);
      }
      logF = Math.max(-o.maxStep, Math.min(o.maxStep, logF));
      const base = engine.originalCosts[key].cost;
      const cur = costs[key] ?? base;
      const next = round5(Math.max(base * o.minMult, Math.min(base * o.maxMult, cur * Math.exp(logF))));
      if (next !== cur) {
        costs[key] = next;
        changes.push({ key, from: cur, to: next, why: why.join(", ") });
      }
    }
  }
  // 2 рівень не дешевший за 1 рівень (+5%), інакше покращення втрачає сенс
  for (const [key, info] of Object.entries(engine.units)) {
    if (info.level !== 2) continue;
    const l1 = costs[info.baseKey] ?? engine.originalCosts[info.baseKey].cost;
    const l2 = costs[key] ?? engine.originalCosts[info.baseKey].l2 ?? info.cost;
    if (l2 < l1 * 1.05) {
      costs[key] = round5(l1 * 1.05 + 4);
      changes.push({ key, from: l2, to: costs[key], why: "2 рівень не дешевший за 1" });
    }
  }
  // прибрати записи, що збігаються з початковою ціною
  for (const [key, v] of Object.entries(costs)) {
    const info = engine.units[key];
    if (!info) continue;
    const base = info.level === 2 ? engine.originalCosts[info.baseKey].l2 : engine.originalCosts[key]?.cost;
    if (v === base) delete costs[key];
  }
  return { costs, changes };
}
