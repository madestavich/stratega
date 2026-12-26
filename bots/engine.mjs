/**
 * Рушій ботів: гра без браузера (Node 18+).
 *
 * Завантажує ті самі конфіги й той самий бій, що й гра (game/battleSimulation.js через
 * debug/desyncTest.js), і дає ботам:
 *  - каталог юнітів з цінами, характеристиками й ознаками для рішень;
 *  - runBattle(p1, p2) - бій двох армій у форматі БД (як player1_objects / player2_objects).
 *
 * Канвас і картинки підмінено заглушками: нічого не малюється, бій рахується так само.
 * Баланс (ціни) можна підмінити накладкою без зміни файлів: applyOverlay().
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let quietConsole = null;

function installBrowserStubs() {
  if (globalThis.__strategaStubs) return;
  globalThis.__strategaStubs = true;
  const ctx = new Proxy(
    {},
    {
      get: (t, k) => (k in t ? t[k] : () => ({ data: new Uint8ClampedArray(4) })),
      set: (t, k, v) => ((t[k] = v), true),
    }
  );
  globalThis.window = globalThis.window || {
    location: { hostname: "localhost" },
    addEventListener() {},
    devicePixelRatio: 1,
  };
  globalThis.document = globalThis.document || {
    createElement: () => ({ getContext: () => ctx, width: 0, height: 0, style: {} }),
    getElementById: () => null,
    querySelector: () => null,
    addEventListener() {},
  };
  globalThis.localStorage = globalThis.localStorage || { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.Image = class {
    set src(v) {
      this._src = v;
      try {
        const b = fs.readFileSync(path.join(ROOT, String(v).replace(/^(\.\.\/|\/)+/, "")));
        this.width = b.readUInt32BE(16);
        this.height = b.readUInt32BE(20);
      } catch {
        this.width = this.height = 0;
      }
      setTimeout(() => this.onload && this.onload(), 0);
    }
    get src() {
      return this._src;
    }
  };
  globalThis.fetch = async (url) => {
    const p = path.join(ROOT, String(url).replace(/^https?:\/\/[^/]+/, "").replace(/^(\.\.\/|\/)+/, ""));
    try {
      const t = fs.readFileSync(p, "utf8");
      return { ok: true, status: 200, json: async () => JSON.parse(t), text: async () => t };
    } catch {
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }
  };
}

/** Гра пише багато логів; боти їх глушать (print лишається для власного виводу) */
export function silenceGameLogs() {
  if (quietConsole) return quietConsole;
  const print = console.log.bind(console);
  const printErr = console.error.bind(console);
  console.log = console.warn = console.info = console.debug = console.error = console.trace = () => {};
  quietConsole = { print, printErr };
  return quietConsole;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Відбиток ходу бою: стан усіх юнітів, снарядів і мани героїв кожні 12 тіків (третина секунди)
 * і в тік, коли бій закінчився (або на останньому тіку ліміту). Тіки, дораховані в тому ж кадрі
 * після кінця бою, не враховуються - так само, як у грі вони вже не впливають на результат.
 */
export function newDigest() {
  return { trail: "", final: null };
}
export function digestTick(d, world, maxTicks) {
  if (d.final !== null) return;
  if (world.tick % 12 === 0) d.trail = hashText(d.trail + world.snapshot());
  if (world.outcome || world.tick >= maxTicks) d.final = hashText(d.trail + world.snapshot());
}
export function digestEnd(d, world) {
  return d.final ?? hashText(d.trail + world.snapshot());
}

/** 64-бітний відбиток рядка (два незалежні FNV-1a) */
export function hashText(s) {
  let a = 2166136261;
  let b = 3735928559;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 2246822507);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// Значення за замовчуванням з server/room.php (create_room)
export const GAME_DEFAULTS = { startingMoney: 1000, roundIncome: 200, maxUnitLimit: 40 };

const STATE = {};

/**
 * Завантажує гру один раз на процес. Повертає engine:
 * { shared, rules, cl, BATTLEFIELD, units, races, runBattle, applyOverlay, ... }
 */
export async function loadEngine() {
  if (STATE.engine) return STATE.engine;
  installBrowserStubs();
  silenceGameLogs();
  const { loadShared, SimWorld, runWorld } = await import("../debug/desyncTest.js");
  const { BATTLEFIELD } = await import("../game/battlefield.js");
  const { GridManager } = await import("../import.js");
  // журнал бою для налагодження розсинхрону пише кожну атаку в пам'ять (у грі сторінка
  // перезавантажується щораунду, а боти грають тисячі боїв в одному процесі) - вимикаємо
  const { battleLogger } = await import("../game/battleLogger.js");
  battleLogger.isEnabled = false;
  battleLogger.reset();
  const shared = await loadShared();
  const cl = shared.configLoader;
  const rules = shared.rules;

  // Початкові характеристики, які може змінювати накладка (strength): здоров'я і шкода
  const originalStats = {};
  forEachBase(cl.racesConfig, (race, tier, key, cfg) => {
    originalStats[key] = {
      health: cfg.health,
      attackDamage: cfg.attackDamage,
      bulletDamage: cfg.bulletConfig?.bulletDamage,
      up: cfg.upgrade
        ? {
            health: cfg.upgrade.stats?.health,
            attackDamage: cfg.upgrade.stats?.attackDamage,
            bulletDamage: cfg.upgrade.stats?.bulletDamage,
            bullet: cfg.upgrade.bulletConfig?.bulletDamage,
          }
        : null,
    };
  });
  // Початкові ціни (до накладки балансу), щоб накладка завжди рахувалась від них
  const originalCosts = {};
  forEachBase(cl.racesConfig, (race, tier, key, cfg) => {
    originalCosts[key] = { cost: cfg.cost, l2: cfg.upgrade?.cost ?? null, unlock: cfg.upgrade?.unlockCost ?? null };
  });

  const engine = {
    shared,
    cl,
    rules,
    BATTLEFIELD,
    GridManager,
    SimWorld,
    runWorld,
    originalCosts,
    originalStats,
    overlay: {},
    units: {},
    races: [],
  };
  // початкові ціни вивчення заклять (поле learnCost у spells.json або таблиця за рівнем)
  engine.spellHadLearnCost = {};
  engine.originalSpellCosts = {};
  for (const [id, sp] of Object.entries(rules.spells)) {
    engine.spellHadLearnCost[id] = sp.learnCost;
    engine.originalSpellCosts[id] = rules.learnCost(sp);
  }
  engine.applyOverlay = (overlay) => applyOverlay(engine, overlay);
  engine.runBattle = (p1, p2, opts) => runBattle(engine, p1, p2, opts);
  engine.applyOverlay({});
  engine.originalUnitCost = Object.fromEntries(Object.entries(engine.units).map(([k, u]) => [k, u.cost]));
  STATE.engine = engine;
  return engine;
}

function forEachBase(races, fn) {
  for (const [race, data] of Object.entries(races)) {
    if (race === "war_machines") {
      for (const [key, cfg] of Object.entries(data)) fn(race, "war_machines", key, cfg);
      continue;
    }
    for (const [tier, units] of Object.entries(data.units || {})) {
      for (const [key, cfg] of Object.entries(units)) fn(race, tier, key, cfg);
    }
  }
}

/**
 * Накладка балансу: { costs: { ключ: ціна }, spellCosts: { закляття: ціна вивчення } } -
 * ключ 1 рівня (pikeman) або 2 рівня (halberdier). Множники (raceFactor, unitFactor) - для bots/balance.mjs.
 * Змінює конфіги в пам'яті (бій цін не читає, ними користуються лише боти) і перебудовує каталог.
 */
function applyOverlay(engine, overlay = {}) {
  const costs = overlay.costs || {};
  const strength = overlay.strength || {};
  const { cl, rules, originalCosts, originalStats } = engine;
  const r1 = (v) => Math.round(v * 10) / 10;
  // Сила (strength): множник здоров'я і шкоди юніта 1 або 2 рівня. Спершу - початкові значення.
  forEachBase(cl.racesConfig, (race, tier, key, cfg) => {
    const o = originalStats[key];
    const f1 = strength[key] ?? 1;
    if (o.health !== undefined) cfg.health = f1 === 1 ? o.health : Math.round(o.health * f1);
    if (o.attackDamage !== undefined) cfg.attackDamage = f1 === 1 ? o.attackDamage : r1(o.attackDamage * f1);
    if (o.bulletDamage !== undefined) cfg.bulletConfig.bulletDamage = f1 === 1 ? o.bulletDamage : r1(o.bulletDamage * f1);
    if (!cfg.upgrade || !o.up) return;
    const l2Key = cl.getLevel2Key(key);
    const f2 = (l2Key && strength[l2Key]) ?? 1;
    if (!cfg.upgrade.stats && f2 === 1) return;
    const st = (cfg.upgrade.stats ||= {});
    // 2 рівень без явного значення бере його з 1 рівня (уже зі своєю силою) - тоді f2 множить і його
    for (const k of ["health", "attackDamage", "bulletDamage"]) {
      const orig = o.up[k];
      if (orig !== undefined) st[k] = f2 === 1 ? orig : k === "health" ? Math.round(orig * f2) : r1(orig * f2);
      else if (f2 !== 1 && k !== "bulletDamage") {
        const v1 = k === "health" ? o.health : o.attackDamage;
        if (v1 !== undefined) st[k] = k === "health" ? Math.round(v1 * f2) : r1(v1 * f2);
      } else delete st[k];
    }
    if (o.up.bullet !== undefined) cfg.upgrade.bulletConfig.bulletDamage = f2 === 1 ? o.up.bullet : r1(o.up.bullet * f2);
  });
  forEachBase(cl.racesConfig, (race, tier, key, cfg) => {
    const orig = originalCosts[key];
    cfg.cost = costs[key] ?? orig.cost;
    if (cfg.upgrade) {
      const l2Key = cl.getLevel2Key(key);
      if (orig.l2 !== null || costs[l2Key] !== undefined) cfg.upgrade.cost = costs[l2Key] ?? orig.l2;
      if (orig.unlock === null) delete cfg.upgrade.unlockCost;
    }
  });
  // множник плати за відкриття 2 рівня (progression.json unitUpgrade.unlockCostMultiplier)
  if (engine.originalUnlockMultiplier === undefined) engine.originalUnlockMultiplier = rules.upgrade.unlockCostMultiplier ?? 2;
  rules.upgrade.unlockCostMultiplier = overlay.unlockMultiplier ?? engine.originalUnlockMultiplier;
  const spellCosts = overlay.spellCosts || {};
  for (const [id, sp] of Object.entries(rules.spells)) {
    if (spellCosts[id] !== undefined) sp.learnCost = spellCosts[id];
    else if (engine.spellHadLearnCost?.[id] !== undefined) sp.learnCost = engine.spellHadLearnCost[id];
    else delete sp.learnCost;
  }
  engine.overlay = overlay;
  buildCatalog(engine);
  return engine;
}

const TIERS = { tier_one: 1, tier_two: 2, tier_three: 3, tier_four: 4, war_machines: 0 };

/** Каталог: усе, що бот може купити, з ціною і ознаками для рішень */
function buildCatalog(engine) {
  const { cl, rules } = engine;
  const units = {};
  const byRace = {};
  for (const [key, info] of Object.entries(cl.unitLookup)) {
    const base =
      info.race === "war_machines"
        ? cl.racesConfig.war_machines[key]
        : cl.racesConfig[info.race].units[info.tier][info.baseKey || key];
    if (!base) continue;
    const level = info.level || 1;
    const cfg = info.race === "war_machines" ? { ...base } : rules.levelConfig(base, level);
    const cost = info.race === "war_machines" ? base.cost || 0 : rules.unitCost(base, level);
    if (!(cost > 0)) continue;
    const hp = cfg.health || 1;
    const ranged = !!cfg.isRanged;
    const dmg = ranged ? cfg.bulletConfig?.bulletDamage || cfg.attackDamage || 0 : cfg.attackDamage || 0;
    const pause = Math.max(0.3, cfg.attackSpeed || 1);
    const heal = cfg.auraConfig?.healAmount ? cfg.auraConfig.healAmount / ((cfg.auraConfig.auraCooldown || 2000) / 1000) : 0;
    const dps = dmg / pause + heal * 0.5;
    const ad = 1 + 0.03 * (((cfg.attack || 0) + (cfg.defense || 0)) / 2);
    // "Сила" за законом Ланчестера: сила армії ~ N^2 * hp * dps, тобто юніт важить sqrt(hp*dps)
    const power = Math.sqrt(hp * Math.max(0.1, dps)) * ad;
    const u = {
      key,
      race: info.race,
      tier: TIERS[info.tier] ?? 1,
      baseKey: info.baseKey || key,
      level,
      level2Key: info.level2Key || null,
      cost,
      unlockCost: level === 2 ? rules.unlockCost(base) : 0,
      upgradeDiff: level === 2 ? rules.upgradeDiff(base) : 0,
      w: base.gridWidth || 1,
      h: base.gridHeight || 1,
      hp,
      dps,
      power,
      ranged,
      attacks: dmg > 0,
      speed: cfg.moveSpeed || 0,
      stationary: !(cfg.moveSpeed > 0),
      caster: !!(base.casts || cfg.casts || base.spellcaster),
      // ознаки для "контр-матриці" бота (0..1)
      feat: [
        ranged ? 1 : 0,
        Math.min(1, (cfg.moveSpeed || 0) / 30),
        Math.min(1, ((base.gridWidth || 1) * (base.gridHeight || 1)) / 9),
        Math.min(1, hp / (hp + dps * 8)),
      ],
    };
    units[key] = u;
    (byRace[info.race] ||= []).push(key);
  }
  for (const list of Object.values(byRace)) list.sort();
  engine.units = units;
  engine.byRace = byRace;
  engine.races = Object.keys(cl.racesConfig).filter((r) => r !== "war_machines" && r !== "neutral");
}

/** Що може купити гравець раси (свої юніти + бойові машини; "all" - усі) */
export function shopFor(engine, race) {
  if (race === "all") return Object.keys(engine.units).sort();
  return [...(engine.byRace[race] || []), ...(engine.byRace.war_machines || [])];
}

const TICKS_PER_SECOND = 36;
/** Запобіжник для боїв "до кінця": армії, що не можуть дістати одна одну, билися б вічно */
const ENDLESS_BATTLE_SECONDS = 1800;

/**
 * Бій двох армій. p1 - творець кімнати (ліва половина), p2 - гість (права).
 * Повертає { winner: 1|2|0, ticks, timeout, alive: [n1, n2], killedHp: [hp, вбите гравцем 1, вбите гравцем 2],
 *            valueLeft: [частка вартості армії 1, армії 2], maxTicks }.
 * maxSeconds: 0 - битися до кінця (зупиняє лише запобіжник ENDLESS_BATTLE_SECONDS).
 */
async function runBattle(engine, p1, p2, { maxSeconds = 120, digest = false } = {}) {
  // дати дозавантажитись фоновим завантаженням попереднього бою (спрайт героя - лише картинка):
  // без цього в довгому циклі без пауз вони накопичуються в пам'яті разом зі старими світами
  await new Promise((r) => setImmediate(r));
  const w = new engine.SimWorld(engine.shared, true);
  await w.load({ p1, p2 });
  const maxTicks = (maxSeconds || ENDLESS_BATTLE_SECONDS) * TICKS_PER_SECOND;
  const dig = digest ? newDigest() : null;
  const res = await engine.runWorld(
    w,
    () => 1000 / 60,
    0,
    (world) => {
      if (dig) digestTick(dig, world, maxTicks);
      return world.tick < maxTicks;
    },
    () => false,
    Infinity // без пауз на віддачу керування: у Node поза браузером вони лише гають час
  );
  const om = w.objectManager;
  const own = om.objects;
  const enemy = om.enemyObjects;
  const units = engine.units;
  const value = (list, alive) =>
    list.reduce((s, u) => {
      const c = units[u.unitType]?.cost || 50;
      if (u.isSummoned || u.isClone) return s;
      return s + (alive ? (u.isDead ? 0 : c * Math.max(0, u.health) / (u.maxHealth || 1)) : c);
    }, 0);
  const killed = (list) =>
    list.filter((u) => (u.isDead || u.health <= 0) && !u.isSummoned).reduce((s, u) => s + (u.maxHealth || 0), 0);
  const v1 = value(own, true) / Math.max(1, value(own, false));
  const v2 = value(enemy, true) / Math.max(1, value(enemy, false));
  let winner = w.outcome?.winnerId === "current_player" ? 1 : w.outcome?.winnerId === "other_player" ? 2 : 0;
  const timeout = !w.outcome;
  // Нічия за часом: перемагає той, у кого лишилась більша частка вартості армії
  if (timeout) winner = v1 > v2 + 0.02 ? 1 : v2 > v1 + 0.02 ? 2 : 0;
  // відбиток кінцевого стану бою (усі юніти: клітинка, координати, здоров'я, анімація, снаряди, мана) -
  // для перевірки, що бій однаковий в одному потоці, у кількох потоках і після оптимізацій
  const finalDigest = dig ? digestEnd(dig, w) : undefined;
  w.spellManager?.stopBattle?.();
  return {
    digest: finalDigest,
    winner,
    ticks: w.tick,
    maxTicks,
    timeout,
    status: res,
    alive: [own.filter((u) => !u.isDead).length, enemy.filter((u) => !u.isDead).length],
    killedHp: [killed(enemy), killed(own)],
    valueLeft: [v1, v2],
  };
}
