/**
 * Бот Stratega: рішення гравця між раундами.
 *
 * Бот робить те саме, що й людина в грі, і за тими самими правилами:
 *  - наймає героя (раз), вибирає вторинні навички з пропозицій на новому рівні;
 *  - купує юнітів своєї раси і бойові машини (ліміт 40 покупок за гру, продажу немає);
 *  - ставить їх на свою половину поля назавжди (клітинка не змінюється);
 *  - відкриває 2 рівень, ставить юнітів 2 рівня, покращує поставлених юнітів 1 рівня;
 *  - вивчає закляття героя за золото;
 *  - збирає швидких юнітів у групу "мисливців" з наказом іти на стрільців ворога.
 *
 * Як саме він це робить, задає геном - набір чисел, який навчання підбирає самогрою
 * (bots/train.mjs), а грати проти нього можна в кімнаті (roomBot.js). Рішення детерміновані від сіда, тож матч можна відтворити.
 *
 * Бот універсальний: гени задають гру на звичайних умовах кімнати, а гени пристосування
 * (genome.ctx) зсувають їх залежно від стартового золота, доходу, ліміту юнітів і стадії гри.
 * Скільки буде раундів, бот не знає (у грі кінця немає) - дивиться вперед на ген plan.
 */
import { shopFor, mulberry32, GAME_DEFAULTS } from "./catalog.js";

const FEATS = 4;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** Межі глобальних генів (значення поза межами обрізаються) */
export const GENE_RANGES = {
  eff: [0, 2], // вага "сили за золото"
  slot: [0, 2.5], // наскільки шкода займати слот дешевим юнітом
  slotGamma: [0.15, 1.5], // яка ціна юніта вважається "повноцінною" для слота
  tau: [0.03, 0.6], // випадковість вибору (температура)
  plan: [1, 40], // на скільки раундів уперед рахує дохід, коли ділить золото між слотами
  horizon: [0, 4], // на скільки раундів уперед можна відкласти золото на кращого юніта
  saveMargin: [0, 1.5], // наскільки кращим має бути "омріяний" юніт, щоб на нього збирати
  up: [-1.5, 1.5], // схильність до 2 рівня (відкриття і покращення)
  spell: [-2, 2], // схильність до заклять
  spellCap: [0, 6], // скільки заклять максимум вчити
  ranged: [-1.5, 1.5],
  wm: [-2, 1], // бойові машини
  front: [0, 1], // наскільки далеко від центру поля стоїть ближній бій (0 - впритул до центру)
  back: [0, 1], // наскільки далеко від свого краю стоять стрільці
  spreadY: [0.1, 1], // розкид по висоті
  flank: [0, 0.8], // частка ближнього бою на флангах
  hunt: [0, 1], // частка швидких юнітів у групі мисливців
  huntMove: [0, 1], // >0.5: мисливці спершу йдуть до цілі, потім б'ються
};

/** Умови, на які зважають гени пристосування: на звичайних умовах кімнати на початку гри всі - нулі */
const CTX_FEATS = 4;
function contextFeatures(settings, round) {
  const ratio = (v, usual) => clamp(Math.log2(Math.max(1, v) / usual) / 3, -2, 2);
  return [
    ratio(settings.startingMoney, GAME_DEFAULTS.startingMoney),
    ratio(settings.roundIncome, GAME_DEFAULTS.roundIncome),
    ratio(settings.maxUnitLimit, GAME_DEFAULTS.maxUnitLimit),
    (round - 1) / (round + 7), // стадія гри: 0 на старті, далі до 1
  ];
}

const DEFAULT_PLAN = 8;
const TIER_BIAS = [0, 0, 0, 0, 0]; // індекс = тір (0 - бойові машини)

function randn(rng) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Гени пристосування: зсув кожного глобального гена (у частках його діапазону) і тірів на одиницю умови */
function contextGenes(value) {
  const row = () => Array.from({ length: CTX_FEATS }, value);
  return { g: Object.fromEntries(Object.keys(GENE_RANGES).map((k) => [k, row()])), tier: TIER_BIAS.map(row) };
}

/** Геном, навчений до появи генів пристосування: додає їх нульовими, а з rng - випадковими */
export function completeGenome(genome, rng = null) {
  if (genome.ctx) return genome;
  const [a, b] = GENE_RANGES.plan;
  return {
    ...genome,
    g: { ...genome.g, plan: rng ? a + rng() * (b - a) : DEFAULT_PLAN },
    ctx: contextGenes(rng ? () => randn(rng) * 0.15 : () => 0),
  };
}

/** Геном, пристосований до умов матчу і стадії гри */
function adaptGenome(genome, settings, round) {
  const x = contextFeatures(settings, round);
  const shift = (row) => row.reduce((s, w, i) => s + w * x[i], 0);
  const g = {};
  for (const [k, [a, b]] of Object.entries(GENE_RANGES)) g[k] = clamp(genome.g[k] + (b - a) * shift(genome.ctx.g[k]), a, b);
  return { ...genome, g, tier: genome.tier.map((v, i) => v + shift(genome.ctx.tier[i])) };
}

/** Випадковий геном для раси */
export function randomGenome(engine, race, rng, id = null) {
  const g = {};
  for (const [k, [a, b]] of Object.entries(GENE_RANGES)) g[k] = a + rng() * (b - a);
  const pref = {};
  for (const key of shopFor(engine, race)) pref[key] = randn(rng) * 0.5;
  const skill = {};
  for (const id of Object.keys(engine.rules.skills)) skill[id] = randn(rng) * 0.7;
  const spell = {};
  for (const id of Object.keys(engine.rules.spells)) spell[id] = randn(rng) * 0.7;
  const heroes = engine.rules.heroesForRace(race);
  return {
    id: id || `${race}-${Math.floor(rng() * 1e9).toString(36)}`,
    race,
    hero: heroes.length ? heroes[Math.floor(rng() * heroes.length)][0] : null,
    g,
    tier: TIER_BIAS.map(() => randn(rng) * 0.3),
    W: Array.from({ length: FEATS * FEATS }, () => randn(rng) * 0.3),
    pref,
    skill,
    spell,
    ctx: contextGenes(() => randn(rng) * 0.15),
    born: 0,
    parent: null,
  };
}

/** Мутація: шум на частині генів; герой лишається (кожен має своїх ботів - train.mjs) */
export function mutate(engine, genome, rng, strength = 1, id = null) {
  const c = JSON.parse(JSON.stringify(completeGenome(genome)));
  c.id = id || `${genome.race}-${Math.floor(rng() * 1e9).toString(36)}`;
  c.parent = genome.id;
  const p = 0.25;
  for (const [k, [a, b]] of Object.entries(GENE_RANGES)) {
    if (rng() < p) c.g[k] = clamp(c.g[k] + randn(rng) * 0.15 * (b - a) * strength, a, b);
  }
  const jitter = (obj, s) => {
    for (const k of Object.keys(obj)) if (rng() < p) obj[k] += randn(rng) * s * strength;
  };
  jitter(c.pref, 0.35);
  jitter(c.skill, 0.4);
  jitter(c.spell, 0.4);
  c.tier = c.tier.map((v) => (rng() < p ? v + randn(rng) * 0.2 * strength : v));
  c.W = c.W.map((v) => (rng() < p ? v + randn(rng) * 0.2 * strength : v));
  for (const row of [...Object.values(c.ctx.g), ...c.ctx.tier]) jitter(row, 0.1);
  // нові юніти/закляття в конфігах (після оновлення гри) отримують нейтральну вагу
  for (const key of shopFor(engine, c.race)) if (c.pref[key] === undefined) c.pref[key] = 0;
  for (const id of Object.keys(engine.rules.spells)) if (c.spell[id] === undefined) c.spell[id] = 0;
  for (const id of Object.keys(engine.rules.skills)) if (c.skill[id] === undefined) c.skill[id] = 0;
  return c;
}

/** Схрещування двох геномів однієї раси (кожен ген від одного з батьків, герой - від першого) */
export function crossover(a, b, rng, id) {
  a = completeGenome(a);
  b = completeGenome(b);
  const c = JSON.parse(JSON.stringify(a));
  c.id = id;
  c.parent = `${a.id}+${b.id}`;
  const pick = (x, y) => (rng() < 0.5 ? x : y);
  for (const k of Object.keys(c.g)) c.g[k] = pick(a.g[k], b.g[k] ?? a.g[k]);
  for (const sec of ["pref", "skill", "spell"]) {
    for (const k of Object.keys(c[sec])) c[sec][k] = pick(a[sec][k], b[sec]?.[k] ?? a[sec][k]);
  }
  c.tier = c.tier.map((v, i) => pick(v, b.tier[i] ?? v));
  c.W = c.W.map((v, i) => pick(v, b.W[i] ?? v));
  for (const k of Object.keys(c.ctx.g)) c.ctx.g[k] = [...pick(a.ctx.g[k], b.ctx.g[k])];
  c.ctx.tier = c.ctx.tier.map((row, i) => [...pick(row, b.ctx.tier[i])]);
  return c;
}

// ---------- Стан гравця в матчі ----------

export function newPlayer(engine, genome, side, settings) {
  const { BATTLEFIELD, GridManager } = engine;
  genome = completeGenome(genome);
  return {
    genome,
    tuned: genome, // геном, пристосований до умов і раунду (playRound)
    race: genome.race,
    side, // 1 - лівий (творець кімнати), 2 - правий (гість)
    gold: settings.startingMoney,
    bought: 0, // лічильник покупок (ліміт гри не зменшується)
    units: [], // { key, col, row, group }
    unlocked: new Set(),
    hero: null,
    groups: {},
    grid: new GridManager(engine.shared.ctx, BATTLEFIELD),
    spent: {}, // золото за статтями: ключ юніта / "spell:id"
    log: [],
  };
}

/** Юніти армії з формату БД */
export function unitsFromData(data) {
  return Object.entries(data || {})
    .filter(([key]) => !key.startsWith("_"))
    .flatMap(([key, list]) => list.map(([col, row, group]) => ({ key, col, row, group })));
}

/** Гравець, відновлений зі збереженої армії (у грі сторінка перезавантажується щораунду) */
export function restorePlayer(engine, genome, side, settings, { data, hero, gold, bought }) {
  const player = newPlayer(engine, genome, side, settings);
  player.gold = gold;
  player.bought = bought;
  player.units = unitsFromData(data);
  player.unlocked = new Set(data?._unlocked || []);
  player.groups = data?._groups || {};
  player.hero = hero;
  for (const u of player.units) {
    const info = engine.units[u.key];
    if (info) occupy(player.grid, info, u.col, u.row);
  }
  return player;
}

/** Армія у форматі БД (player1_objects / player2_objects) */
export function armyData(player) {
  const data = {};
  for (const u of player.units) {
    const pos = u.group ? [u.col, u.row, u.group] : [u.col, u.row];
    (data[u.key] ||= []).push(pos);
  }
  if (Object.keys(player.groups).length) data._groups = JSON.parse(JSON.stringify(player.groups));
  if (player.unlocked.size) data._unlocked = [...player.unlocked].sort();
  if (player.hero) data._hero = JSON.parse(JSON.stringify(player.hero));
  return data;
}

/** Що бот знає про суперника на момент розстановки: його армія з минулого раунду */
export function enemyView(engine, player) {
  const feat = new Array(FEATS).fill(0);
  let gold = 0;
  let rc = 0;
  let rr = 0;
  let rn = 0;
  for (const u of player.units) {
    const info = engine.units[u.key];
    if (!info) continue;
    gold += info.cost;
    for (let i = 0; i < FEATS; i++) feat[i] += info.feat[i] * info.cost;
    if (info.ranged || info.stationary) {
      rc += u.col;
      rr += u.row;
      rn++;
    }
  }
  if (gold > 0) for (let i = 0; i < FEATS; i++) feat[i] /= gold;
  return { feat, gold, rangedAt: rn ? [Math.round(rc / rn), Math.round(rr / rn)] : null, count: player.units.length };
}

// ---------- Рішення ----------

function counterScore(genome, info, view) {
  if (!view || !view.gold) return 0;
  let s = 0;
  for (let i = 0; i < FEATS; i++) for (let j = 0; j < FEATS; j++) s += genome.W[i * FEATS + j] * info.feat[i] * view.feat[j];
  return s;
}

function unitUtility(genome, info, view) {
  const g = genome.g;
  const bias =
    (genome.pref[info.key] ?? 0) +
    (genome.tier[info.tier] ?? 0) +
    (info.ranged ? g.ranged : 0) +
    (info.race === "war_machines" ? g.wm : 0) +
    counterScore(genome, info, view);
  return Math.pow(info.power, 0.5 + 0.5 * g.eff) * Math.exp(bias);
}

function softPick(cands, tau, rng) {
  const best = Math.max(...cands.map((c) => c.score));
  const ws = cands.map((c) => Math.exp((Math.log(c.score) - Math.log(best)) / tau));
  const sum = ws.reduce((a, b) => a + b, 0);
  let r = rng() * sum;
  for (let i = 0; i < cands.length; i++) {
    r -= ws[i];
    if (r <= 0) return cands[i];
  }
  return cands[cands.length - 1];
}

function heroStats(engine, player) {
  return player.hero ? engine.rules.heroStats(player.hero) : null;
}

/**
 * Хід між раундами. ctx: { round, settings, view (enemyView), rng, mistakes }.
 * mistakes - частка покупок навмання (0..1), так грає слабший бот кімнати; у навчанні її немає.
 * Повертає список дій (для журналу).
 */
export function playRound(engine, player, ctx) {
  const { rules } = engine;
  const genome = (player.tuned = adaptGenome(player.genome, ctx.settings, ctx.round));
  const g = genome.g;
  const rng = ctx.rng;
  const actions = [];
  const spend = (what, amount) => {
    player.gold -= amount;
    player.spent[what] = (player.spent[what] || 0) + amount;
  };

  // 1. Герой (раз за гру, найм безкоштовний)
  if (!player.hero && genome.hero && rules.heroDef(genome.hero)) {
    const cost = rules.heroRules.hireCost || 0;
    if (player.gold >= cost) {
      player.hero = rules.newHeroState(genome.hero);
      if (cost) spend("hero", cost);
      actions.push(`hero ${genome.hero}`);
    }
  }
  // 2. Навички з пропозицій нового рівня
  while (player.hero?.offers?.length) {
    const offer = player.hero.offers[0];
    const choice = [...offer].sort((a, b) => (genome.skill[b] ?? 0) - (genome.skill[a] ?? 0))[0];
    if (!rules.chooseSkill(player.hero, choice)) player.hero.offers.shift();
    else actions.push(`skill ${choice}`);
  }

  const shop = shopFor(engine, player.race).filter((k) => engine.units[k]);
  const cap = ctx.settings.maxUnitLimit;
  const income = ctx.settings.roundIncome;
  const view = ctx.view;

  for (let step = 0; step < Math.max(120, cap * 3); step++) {
    const slotsLeft = cap - player.bought;
    const futureGold = player.gold + income * g.plan;
    const gps = futureGold / Math.max(1, slotsLeft);
    const slotFactor = (info) => Math.pow(Math.min(1, info.cost / (g.slotGamma * gps)), g.slot);
    const cands = [];
    let dream = null;

    // юніти
    if (slotsLeft > 0) {
      for (const key of shop) {
        const info = engine.units[key];
        if (info.level === 2 && !player.unlocked.has(info.baseKey)) continue;
        const score = (unitUtility(genome, info, view) * slotFactor(info)) / info.cost;
        if (!(score > 0)) continue;
        if (!dream || score > dream.score) dream = { score, cost: info.cost };
        if (info.cost <= player.gold) cands.push({ type: "buy", key, cost: info.cost, score });
      }
    }
    // покращення поставлених юнітів 1 рівня
    const placedL1 = {};
    for (const u of player.units) {
      const info = engine.units[u.key];
      if (info?.level === 1 && info.level2Key && engine.units[info.level2Key]) (placedL1[info.baseKey] ||= []).push(u);
    }
    for (const [baseKey, list] of Object.entries(placedL1)) {
      const l1 = engine.units[baseKey];
      const l2 = engine.units[l1.level2Key];
      const gain = unitUtility(genome, l2, view) - unitUtility(genome, l1, view);
      if (gain <= 0) continue;
      const diff = Math.max(1, l2.upgradeDiff);
      if (player.unlocked.has(baseKey)) {
        if (diff <= player.gold) cands.push({ type: "upgrade", baseKey, cost: diff, score: (gain * Math.exp(g.up)) / diff });
      } else if (l2.unlockCost <= player.gold) {
        const n = list.length;
        const score = ((n * gain + unitUtility(genome, l2, view) * 0.5) * Math.exp(g.up)) / (l2.unlockCost + n * diff);
        cands.push({ type: "unlock", baseKey, cost: l2.unlockCost, score });
      }
    }
    // відкриття 2 рівня, якщо таких юнітів ще не стоїть (щоб ставити одразу 2 рівень)
    if (slotsLeft > 0) {
      for (const key of shop) {
        const info = engine.units[key];
        if (info.level !== 2 || player.unlocked.has(info.baseKey) || placedL1[info.baseKey]) continue;
        if (info.unlockCost + info.cost > player.gold + income) continue;
        if (info.unlockCost > player.gold) continue;
        const score = (unitUtility(genome, info, view) * slotFactor(info) * Math.exp(g.up)) / (info.unlockCost + info.cost);
        cands.push({ type: "unlock", baseKey: info.baseKey, cost: info.unlockCost, score: score * 0.8 });
      }
    }
    // закляття
    const stats = heroStats(engine, player);
    if (stats && (player.hero.spells?.length || 0) < Math.round(g.spellCap)) {
      const armyPower = player.units.reduce((s, u) => s + (engine.units[u.key]?.power || 0), 0) + 50;
      for (const [id, spell] of Object.entries(rules.spells)) {
        if (player.hero.spells.includes(id) || !rules.canLearn(stats, spell)) continue;
        const cost = rules.learnCost(spell);
        if (cost > player.gold) continue;
        const mana = rules.spellCost(stats, spell);
        if (mana > stats.mana) continue;
        const score = (armyPower * 0.06 * Math.exp((genome.spell[id] ?? 0) + g.spell)) / cost;
        cands.push({ type: "spell", id, cost, score });
      }
    }
    if (!cands.length) break;

    const mistake = ctx.mistakes > 0 && rng() < ctx.mistakes;
    const pick = mistake ? cands[Math.floor(rng() * cands.length)] : softPick(cands, g.tau, rng);
    // накопичення: кращий юніт буде доступний за кілька раундів - чекаємо його
    if (
      !mistake &&
      dream &&
      dream.cost > player.gold &&
      dream.cost <= player.gold + income * Math.floor(g.horizon) &&
      dream.score > pick.score * (1 + g.saveMargin)
    ) {
      actions.push(`save for ${dream.cost}`);
      break;
    }

    if (pick.type === "buy") {
      const info = engine.units[pick.key];
      const spot = placeUnit(engine, player, info, rng, view);
      if (!spot) {
        // місця немає - більше цього юніта не пропонуємо
        shop.splice(shop.indexOf(pick.key), 1);
        continue;
      }
      spend(pick.key, info.cost);
      player.bought++;
      player.units.push({ key: pick.key, col: spot[0], row: spot[1], group: maybeHunter(engine, player, info, rng) });
      actions.push(`buy ${pick.key}`);
    } else if (pick.type === "upgrade") {
      const u = placedL1[pick.baseKey][0];
      u.key = engine.units[pick.baseKey].level2Key;
      spend(u.key, pick.cost);
      actions.push(`upgrade ${pick.baseKey}`);
    } else if (pick.type === "unlock") {
      player.unlocked.add(pick.baseKey);
      spend(engine.units[pick.baseKey].level2Key, pick.cost);
      actions.push(`unlock ${pick.baseKey}`);
    } else if (pick.type === "spell") {
      player.hero.spells.push(pick.id);
      spend(`spell:${pick.id}`, pick.cost);
      actions.push(`spell ${pick.id}`);
    }
  }

  updateHuntGroup(engine, player, view);
  return actions;
}

// ---------- Розстановка ----------

function zone(engine) {
  const B = engine.BATTLEFIELD;
  return { mid: Math.floor(B.cols / 2), top: B.skyRows, bottom: B.rows - 1, cols: B.cols };
}

function occupy(grid, info, col, row) {
  for (let r = row; r < row + info.h; r++) for (let c = col; c < col + info.w; c++) grid.grid[r][c].occupied = true;
}

/** Клітинка для юніта: бажане місце за генами + найближча вільна в межах своєї половини */
export function placeUnit(engine, player, info, rng, view) {
  const g = player.tuned.g;
  const z = zone(engine);
  const w = info.w;
  const h = info.h;
  const back = info.ranged || info.stationary;
  // колонки рахуємо для лівого гравця (0 - край), потім віддзеркалюємо
  const maxCol = z.mid - 1 - (w - 1);
  let col;
  if (back) col = 2 + Math.round(g.back * 22 + rng() * 4);
  else col = maxCol - Math.round(g.front * 24 + rng() * 5);
  col = clamp(col, 1, maxCol);
  const center = (z.top + z.bottom) / 2;
  const span = ((z.bottom - z.top) / 2) * g.spreadY;
  let row = center + (rng() * 2 - 1) * span;
  if (!back && rng() < g.flank) row = rng() < 0.5 ? z.top + 3 + rng() * 10 : z.bottom - h - 3 - rng() * 10;
  row = clamp(Math.round(row), z.top, z.bottom - (h - 1));

  const shape = { gridWidth: w, gridHeight: h, expansionDirection: "bottomRight" };
  const grid = player.grid;
  for (let r = 0; r < 60; r++) {
    // спіраль навколо бажаної клітинки
    for (let dc = -r; dc <= r; dc++) {
      for (const dr of r === 0 ? [0] : [-r, r]) {
        const ok = tryCell(col + dc, row + dr);
        if (ok) return ok;
      }
    }
    for (let dr = -r + 1; dr <= r - 1; dr++) {
      for (const dc of [-r, r]) {
        const ok = tryCell(col + dc, row + dr);
        if (ok) return ok;
      }
    }
  }
  return null;

  function tryCell(c, r) {
    if (c < 0 || c > maxCol || r < z.top || r + h - 1 > z.bottom) return null;
    const realCol = player.side === 1 ? c : z.cols - 1 - c - (w - 1);
    if (!grid.canPlaceAt(shape, realCol, r)) return null;
    // займаємо клітинки, щоб наступний юніт не став на це місце
    occupy(grid, info, realCol, r);
    return [realCol, r];
  }
}

function maybeHunter(engine, player, info, rng) {
  const g = player.tuned.g;
  if (info.ranged || info.stationary || info.speed < 15) return undefined;
  return rng() < g.hunt ? 1 : undefined;
}

/** Група мисливців іде на стрільців суперника (за його армією з минулого раунду) */
function updateHuntGroup(engine, player, view) {
  const g = player.tuned.g;
  const has = player.units.some((u) => u.group === 1);
  if (!has) {
    delete player.groups[1];
    return;
  }
  const z = zone(engine);
  const target = view?.rangedAt || [player.side === 1 ? z.cols - 8 : 8, Math.round((z.top + z.bottom) / 2)];
  player.groups[1] = {
    actionPriorities: g.huntMove > 0.5 ? ["move", "attack"] : ["attack", "move"],
    moveTarget: target,
  };
}

/** Досвід героя після бою + золото героя (Маєтки, спеціальність) на новий раунд */
export function afterBattle(engine, player, killedHp, rng) {
  if (!player.hero) return 0;
  const levels = engine.rules.gainXp(player.hero, engine.rules.battleXp(killedHp, player.hero), rng);
  return levels;
}

export function heroIncome(engine, player, roundIncome) {
  const stats = heroStats(engine, player);
  return stats ? engine.rules.heroIncome(stats, roundIncome) : 0;
}

export { mulberry32 };
