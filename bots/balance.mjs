/**
 * Підбір балансу за статистикою самогри.
 *
 * Принцип - узгоджені, м'які зміни замість точкових латок:
 *  - ціна юніта = початкова ціна × множник раси × множник юніта, округлена до "охайного" числа
 *    (до 5 до 100 золота, до 10 до 250, до 25 до 1000, до 50 до 2500, далі до 100);
 *  - множник раси вирівнює раси між собою: раса, що виграє частіше за 50%, дорожчає вся
 *    однаково, тож співвідношення цін усередині раси не ламається;
 *  - множник юніта вирівнює юнітів усередині раси: юніт, на якого найкращі боти витрачають
 *    набагато більше золота, ніж на середнього, або чиє золото частіше в армії переможця,
 *    дорожчає; юніт, якого майже не купують, дешевшає. Мета - щоб кожен юніт мав свою нішу;
 *  - кожен крок малий (до maxStep), а множники юнітів щокроку трохи тягнуться назад до 1:
 *    зміна лишається, лише якщо статистика підтверджує її знову і знову;
 *  - 2 рівень завжди помітно дорожчий за 1 рівень (не менше ×1,1), інакше прокачка втрачає сенс;
 *  - те саме для заклять: ціна вивчення = базова ціна рівня × множник закляття;
 *  - якщо ціна вже на межі, а юніт і далі ігнорують (або навпаки, беруть усі), проблема не в ціні,
 *    а в самому юніті: тоді змінюється його сила - здоров'я і шкода разом, на 4% за крок
 *    (у межах 0,75-1,35). Коли юніт стає корисним, ціна сама повертається ближче до початкової.
 * Межі: множник раси 0,8-1,25, множник юніта і закляття 0,6-1,6.
 */

export const TUNE_DEFAULTS = {
  maxStep: 0.04,
  raceRate: 0.4, // 1% відхилення вінрейту раси -> 0,4% до цін раси за крок
  popRate: 0.02,
  perfRate: 0.25,
  shrink: 0.97, // уточнюючі множники юнітів щокроку тягнуться до 1
  raceRange: [0.8, 1.25],
  unitRange: [0.6, 1.6], // поверх калібрування (baseFactor): чи беруть юніта замість інших
  minRaceGames: 60,
  strengthStep: 0, // силу змінює калібрування (bots/calibrate.mjs); тут - лише ціни
  strengthRange: [0.75, 1.35],
};

/** Охайне число за величиною: 5, 10, 25, 50, 100 */
export function niceRound(v) {
  const step = v < 100 ? 5 : v < 250 ? 10 : v < 1000 ? 25 : v < 2500 ? 50 : 100;
  return Math.max(step, Math.round(v / step) * step);
}

const clamp = (v, [a, b]) => Math.max(a, Math.min(b, v));
const clampLog = (l, m) => Math.max(-m, Math.min(m, l));

/** Початкова ціна юніта за ключем 1 або 2 рівня */
export function originalCost(engine, key) {
  const info = engine.units[key];
  if (!info) return null;
  return engine.originalUnitCost?.[key] ?? null;
}

/**
 * Ціни з множників (накладка зберігає і множники, і готові ціни: гра й арена читають ціни).
 * Повертає { costs, spellCosts } - лише ті, що відрізняються від початкових.
 */
export function deriveCosts(engine, overlay) {
  const rf = overlay.raceFactor || {};
  const uf = overlay.unitFactor || {};
  const bf = overlay.baseFactor || {}; // калібрування (bots/calibrate.mjs): ціна за силою юніта
  const costs = {};
  const price = {};
  for (const [key, info] of Object.entries(engine.units)) {
    const base = originalCost(engine, key);
    if (!base) continue;
    const race = info.race === "war_machines" || info.race === "neutral" ? null : info.race;
    const f = (race ? rf[race] ?? 1 : 1) * (uf[key] ?? 1) * (bf[key] ?? 1);
    price[key] = Math.abs(f - 1) < 0.004 ? base : niceRound(base * f);
  }
  for (const [key, info] of Object.entries(engine.units)) {
    if (info.level !== 2 || price[key] === undefined) continue;
    const l1 = price[info.baseKey];
    if (l1 && price[key] < l1 * 1.1) price[key] = niceRound(Math.max(l1 * 1.1, l1 + 5));
  }
  for (const [key, p] of Object.entries(price)) if (p !== originalCost(engine, key)) costs[key] = p;

  const sf = overlay.spellFactor || {};
  const spellCosts = {};
  for (const [id, f] of Object.entries(sf)) {
    const base = engine.originalSpellCosts?.[id];
    if (!base || Math.abs(f - 1) < 0.004) continue;
    const c = niceRound(base * f);
    if (c !== base) spellCosts[id] = c;
  }
  return { costs, spellCosts };
}

/**
 * Один крок підбору. state.stats - статистика train.mjs, state.overlay - поточна накладка.
 * Повертає { overlay (нова), changes: [{key, from, to, why}] }.
 */
export function tuneStep(engine, state, opts = {}) {
  const o = { ...TUNE_DEFAULTS, ...opts };
  const prev = state.overlay || {};
  const overlay = {
    baseFactor: { ...(prev.baseFactor || {}) },
    raceFactor: { ...(prev.raceFactor || {}) },
    unitFactor: { ...(prev.unitFactor || {}) },
    spellFactor: { ...(prev.spellFactor || {}) },
    strength: { ...(prev.strength || {}) },
  };
  const st = state.stats;
  const strengthNotes = {};
  const why = {};
  const note = (key, text) => (why[key] ||= []).push(text);

  // м'яке повернення до 1: зміна тримається, лише поки її підтверджує статистика
  for (const sec of ["unitFactor", "spellFactor"]) {
    for (const k of Object.keys(overlay[sec])) overlay[sec][k] = Math.exp(Math.log(overlay[sec][k]) * o.shrink);
  }

  const signal = (u, gold, groupGold, groupWin, nKeys, cost) => {
    const share = gold / groupGold;
    const ratio = (share + 0.002) / (1 / nKeys);
    let l = 0;
    const text = [];
    if (ratio > 2) {
      l += o.popRate * Math.log(ratio / 2) * 2;
      text.push(`купують у ${ratio.toFixed(1)}× частіше за середнього`);
    } else if (ratio < 0.3) {
      l -= o.popRate * Math.log(0.3 / ratio);
      text.push(ratio < 0.05 ? "майже не купують" : `купують у ${(1 / ratio).toFixed(1)}× рідше за середнього`);
    }
    if (gold > cost * 30) {
      const perf = u.win / gold - groupWin;
      l += o.perfRate * perf;
      if (Math.abs(perf) > 0.04) text.push(`золото на нього ${perf > 0 ? "частіше" : "рідше"} в армії переможця (${perf > 0 ? "+" : ""}${Math.round(perf * 100)}%)`);
    }
    return { l: clampLog(l, o.maxStep), text };
  };

  // 1. раси
  for (const race of engine.races) {
    const rs = st.races[race];
    if (!rs || rs.g < o.minRaceGames) continue;
    const wr = rs.w / rs.g;
    overlay.raceFactor[race] = clamp((overlay.raceFactor[race] ?? 1) * Math.exp(clampLog(o.raceRate * (wr - 0.5), o.maxStep)), o.raceRange);
    if (Math.abs(wr - 0.5) > 0.02) note(`race:${race}`, `вінрейт ${Math.round(wr * 100)}%`);
  }

  // 2. юніти всередині раси; бойові машини і нейтрали - проти всього золота свого режиму
  const groups = [...engine.races.map((r) => [r, st.units, false]), ["war_machines", st.units, true], ["neutral", st.unitsAll || {}, true]];
  for (const [group, bucket, wide] of groups) {
    const keys = (engine.byRace[group] || []).filter((k) => engine.units[k]);
    if (!keys.length) continue;
    const pool = wide ? Object.keys(bucket) : keys;
    const groupGold = pool.reduce((s, k) => s + (bucket[k]?.win || 0) + (bucket[k]?.lose || 0), 0);
    if (groupGold <= 0) continue;
    const groupWin = pool.reduce((s, k) => s + (bucket[k]?.win || 0), 0) / groupGold;
    // для машин: "середній" - середній юніт усього магазину раси (~18 позицій)
    const nKeys = wide ? (group === "war_machines" ? 18 : Math.max(keys.length, pool.length)) : keys.length;
    for (const key of keys) {
      const u = bucket[key] || { win: 0, lose: 0 };
      const { l, text } = signal(u, u.win + u.lose, groupGold, groupWin, nKeys, engine.units[key].cost);
      if (!l) continue;
      const uf = clamp((overlay.unitFactor[key] ?? 1) * Math.exp(l), o.unitRange);
      overlay.unitFactor[key] = uf;
      text.forEach((t) => note(key, t));
      // ціна вперлась у межу - міняємо силу юніта
      const sNow = overlay.strength[key] ?? 1;
      if (!o.strengthStep) continue;
      if (l < 0 && uf <= o.unitRange[0] * 1.04 && sNow < o.strengthRange[1]) {
        overlay.strength[key] = Math.min(o.strengthRange[1], sNow * Math.exp(o.strengthStep));
        strengthNotes[key] = `навіть за ${Math.round(uf * 100)}% ціни ${text.join(", ")}`;
      } else if (l > 0 && uf >= o.unitRange[1] * 0.96 && sNow > o.strengthRange[0]) {
        overlay.strength[key] = Math.max(o.strengthRange[0], sNow * Math.exp(-o.strengthStep));
        strengthNotes[key] = `навіть за ${Math.round(uf * 100)}% ціни ${text.join(", ")}`;
      }
    }
  }

  // 3. закляття: порівняння з іншими закляттями того ж рівня
  const byLevel = {};
  for (const [id, sp] of Object.entries(engine.rules.spells)) (byLevel[sp.level] ||= []).push(id);
  for (const ids of Object.values(byLevel)) {
    const gold = ids.reduce((s, id) => s + (st.spells[id]?.win || 0) + (st.spells[id]?.lose || 0), 0);
    if (gold <= 0) continue;
    const win = ids.reduce((s, id) => s + (st.spells[id]?.win || 0), 0) / gold;
    for (const id of ids) {
      const u = st.spells[id] || { win: 0, lose: 0 };
      const { l, text } = signal(u, u.win + u.lose, gold, win, ids.length, engine.originalSpellCosts?.[id] || 300);
      if (!l) continue;
      overlay.spellFactor[id] = clamp((overlay.spellFactor[id] ?? 1) * Math.exp(l), o.unitRange);
      text.forEach((t) => note(`spell:${id}`, t.replace("купують", "вивчають")));
    }
  }

  const before = { costs: prev.costs || {}, spellCosts: prev.spellCosts || {} };
  Object.assign(overlay, deriveCosts(engine, overlay));
  const changes = [];
  const cur = (map, key, base) => map[key] ?? base;
  for (const key of Object.keys(engine.units)) {
    const base = originalCost(engine, key);
    const a = cur(before.costs, key, base);
    const b = cur(overlay.costs, key, base);
    if (a !== b) {
      const race = engine.units[key].race;
      const reasons = [...(why[`race:${race}`] || []).map((t) => `раса: ${t}`), ...(why[key] || [])];
      changes.push({ key, from: a, to: b, why: reasons.join("; ") || "повернення до початкової ціни" });
    }
  }
  for (const id of Object.keys(engine.rules.spells)) {
    const base = engine.originalSpellCosts?.[id];
    const a = cur(before.spellCosts, id, base);
    const b = cur(overlay.spellCosts, id, base);
    if (a !== b) changes.push({ key: `spell:${id}`, from: a, to: b, why: (why[`spell:${id}`] || []).join("; ") || "повернення до початкової ціни" });
  }
  for (const [key, note2] of Object.entries(strengthNotes)) {
    const a = prev.strength?.[key] ?? 1;
    const b = overlay.strength[key];
    if (Math.abs(a - b) > 1e-6) changes.push({ key: `strength:${key}`, from: Math.round(a * 100) / 100, to: Math.round(b * 100) / 100, why: note2 });
  }
  return { overlay, changes };
}
