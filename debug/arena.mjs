/**
 * Арена для балансу (Node, без браузера): армії однакової вартості б'ються між собою,
 * на виході - вінрейт кожного юніта ("сила за золото").
 *
 *   node debug/arena.mjs [боїв на юніт=10] [бюджет=3000] [фільтр-ключів] [--json файл] [--cap 40] [--balance файл]
 *
 * --cap N: не більше N юнітів в армії (у грі ліміт 40 покупок, тому за замовчуванням 40;
 *          --cap 60 - стара поведінка, коли рої дешевих юнітів не обмежені).
 * --balance файл: ціни з накладки ботів (bots-data/balance.json); сила юнітів (strength) тут не
 *                 застосовується - після перенесення балансу в races.json арена бачить усе.
 *
 * Кожен бій: армія з одного типу юніта на бюджет проти армії іншого типу на той самий бюджет.
 * Бюджет бою - не менше ціни дорожчого юніта і не більше --cap дешевших (ліміт юнітів гри);
 * дробова частина армії - останній юніт з відповідною часткою здоров'я, тож золото рівне. Суперники обираються детерміновано за сідом, тож прогін повторюється.
 * Бій той самий, що в грі (game/battleSimulation.js, перки, магії героїв немає).
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---- заглушки браузера: канвас нічого не малює, файли читаються з диска ----
const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ data: new Uint8ClampedArray(4) })), set: (t, k, v) => ((t[k] = v), true) });
globalThis.window = globalThis.window || { location: { hostname: "localhost" }, addEventListener() {}, devicePixelRatio: 1 };
globalThis.document = globalThis.document || {
  createElement: () => ({ getContext: () => ctx, width: 0, height: 0, style: {} }),
  getElementById: () => null,
  querySelector: () => null,
  addEventListener() {},
};
globalThis.Image = class {
  set src(v) {
    this._src = v;
    try {
      const b = fs.readFileSync(path.join(ROOT, v.replace(/^(\.\.\/|\/)+/, "")));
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
const print = console.log.bind(console);
console.log = console.warn = console.info = console.debug = () => {};

const { loadShared, SimWorld, runWorld } = await import("./desyncTest.js");
const { BATTLEFIELD } = await import("../game/battlefield.js");

const args = process.argv.slice(2);
const jsonAt = args.indexOf("--json");
const jsonFile = jsonAt >= 0 ? args.splice(jsonAt, 2)[1] : null;
const capAt = args.indexOf("--cap");
const cap = capAt >= 0 ? +args.splice(capAt, 2)[1] : 40;
const balAt = args.indexOf("--balance");
const balanceFile = balAt >= 0 ? args.splice(balAt, 2)[1] : null;
const perUnit = +(args[0] || 10);
const budget = +(args[1] || 3000);
const filter = args[2] || "";

const shared = await loadShared();
const cl = shared.configLoader;
const rules = shared.rules;
if (balanceFile) {
  // ціни з накладки: ключ 1 рівня -> cost, ключ 2 рівня -> upgrade.cost
  const costs = JSON.parse(fs.readFileSync(balanceFile, "utf8")).costs || {};
  for (const [key, cost] of Object.entries(costs)) {
    const info = cl.getUnitInfo(key);
    if (!info) continue;
    if (info.race === "war_machines") cl.racesConfig.war_machines[key].cost = cost;
    else {
      const cfg = cl.racesConfig[info.race].units[info.tier][info.baseKey || key];
      if (info.level === 2) cfg.upgrade.cost = cost;
      else cfg.cost = cost;
    }
  }
}

function baseConfig(key) {
  const info = cl.getUnitInfo(key);
  if (!info || info.race === "war_machines") return null;
  return cl.racesConfig[info.race]?.units?.[info.tier]?.[info.baseKey || key] || null;
}
function unitCost(key) {
  const info = cl.getUnitInfo(key);
  const base = baseConfig(key);
  return base ? rules.unitCost(base, info.level || 1) : 0;
}
const pool = Object.keys(cl.unitLookup)
  .filter((k) => baseConfig(k) && unitCost(k) > 0)
  .sort();

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Бюджет бою двох типів */
function battleBudget(a, b) {
  const ca = unitCost(a);
  const cb = unitCost(b);
  return Math.min(Math.max(budget, ca, cb), cap * Math.min(ca, cb));
}

/** Армія одного типу в шеренгах біля свого краю */
function army(key, left, gold) {
  const cfg = baseConfig(key);
  const w = cfg.gridWidth || 1;
  const h = cfg.gridHeight || 1;
  const count = Math.max(1, Math.ceil(gold / unitCost(key) - 1e-9));
  const positions = [];
  const top = BATTLEFIELD.skyRows + 2;
  const rows = Math.floor((BATTLEFIELD.rows - top - 2) / (h + 1));
  for (let i = 0; i < count; i++) {
    const colIndex = Math.floor(i / rows);
    const row = top + (i % rows) * (h + 1) + (h - 1);
    const offset = 14 + colIndex * (w + 1);
    const col = left ? offset : BATTLEFIELD.cols - 1 - offset - (w - 1);
    positions.push([col, row]);
  }
  return { [key]: positions };
}

const MAX_TICKS = 36 * 120;
async function battle(a, b) {
  const gold = battleBudget(a, b);
  const w = new SimWorld(shared, true);
  await w.load({ p1: army(a, true, gold), p2: army(b, false, gold) });
  // дробовий залишок бюджету - частка здоров'я останнього юніта
  for (const [list, key] of [[w.objectManager.objects, a], [w.objectManager.enemyObjects, b]]) {
    const frac = gold / unitCost(key) - Math.floor(gold / unitCost(key) + 1e-9);
    const last = [...list].sort((x, y) => x.id - y.id).pop();
    if (last && frac > 1e-6) last.health = Math.max(1, last.maxHealth * frac);
  }
  await runWorld(w, () => 1000 / 60, 0, (world) => world.tick < MAX_TICKS, () => false);
  const hpLeft = (list) => list.filter((u) => !u.isDead).reduce((s, u) => s + u.health / (u.maxHealth || 1), 0) / Math.max(1, list.length);
  const winner = w.outcome?.winnerId === "current_player" ? 1 : w.outcome?.winnerId === "other_player" ? 2 : 0;
  return { winner, left: winner === 1 ? hpLeft(w.objectManager.objects) : winner === 2 ? hpLeft(w.objectManager.enemyObjects) : 0 };
}

const stats = Object.fromEntries(pool.map((k) => [k, { key: k, cost: unitCost(k), games: 0, score: 0, margin: 0 }]));
const subjects = pool.filter((k) => !filter || k.includes(filter));
const t0 = Date.now();
let n = 0;
for (const key of subjects) {
  const r = rng(key.split("").reduce((s, c) => s * 31 + c.charCodeAt(0), 7));
  for (let i = 0; i < perUnit; i++) {
    let opp = pool[Math.floor(r() * pool.length)];
    if (opp === key) opp = pool[(pool.indexOf(opp) + 1) % pool.length];
    // по черзі зліва і справа, щоб сторона поля не впливала
    const swap = i % 2 === 1;
    const res = await battle(swap ? opp : key, swap ? key : opp);
    const keyWon = res.winner === (swap ? 2 : 1);
    const oppWon = res.winner === (swap ? 1 : 2);
    for (const [k, won, lost] of [[key, keyWon, oppWon], [opp, oppWon, keyWon]]) {
      const s = stats[k];
      s.games++;
      s.score += won ? 1 : lost ? 0 : 0.5;
      s.margin += won ? res.left : lost ? -res.left : 0;
    }
    n++;
  }
}
const rows = Object.values(stats)
  .filter((s) => s.games > 0)
  .map((s) => ({ ...s, winrate: s.score / s.games, margin: s.margin / s.games }))
  .sort((a, b) => b.winrate - a.winrate || b.margin - a.margin);
print(`Арена: ${n} боїв, бюджет ${budget}, ліміт ${cap} юнітів, ${((Date.now() - t0) / 1000).toFixed(0)} с`);
print("юніт".padEnd(20), "ціна".padStart(6), "боїв".padStart(5), "вінрейт".padStart(8), "запас".padStart(7));
for (const s of rows) {
  print(s.key.padEnd(20), String(s.cost).padStart(6), String(s.games).padStart(5), `${Math.round(s.winrate * 100)}%`.padStart(8), s.margin.toFixed(2).padStart(7));
}
if (jsonFile) fs.writeFileSync(jsonFile, JSON.stringify(rows, null, 2));
