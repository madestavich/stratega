/**
 * Тест розсинхрону: у браузері ганяє випадкові бої, поки не знайде розбіжність.
 *
 * Кожен бій симулюється двічі, як у двох гравців: світ A - творець кімнати (команда 1 - свої),
 * світ B - гість (свої - команда 2). Обидва світи створюють юнітів з тих самих даних БД
 * (objectManager.loadFromData) і крутять той самий крок гри (game/battleSimulation.js), але
 * з різним таймінгом кадрів і різною паузою перед боєм - як різні пристрої й мережа.
 * Після кожного тіку бою стан (юніти, снаряди, мана героїв) порівнюється; перша різниця
 * зупиняє тест і показує сід бою, тік і поля, що розійшлися.
 */

import { ConfigLoader, SpriteLoader, ObjectManager, GridManager, ActionManager } from "../import.js";
import { ProgressionRules } from "../game/progression.js";
import { SpellManager } from "../game/spellManager.js";
import { PerkSystem } from "../game/perks.js";
import { BATTLEFIELD } from "../game/battlefield.js";
import {
  advanceSimulation,
  resetBattleClock,
  resetUnitsForBattle,
  battleOutcome,
} from "../game/battleSimulation.js";

// Ті самі параметри, що в GameManager
const GRID = BATTLEFIELD;
const MOVE_TIME_STEP = Math.round(1000 / 36);
const MAX_BATTLE_TICKS = 36 * 60 * 4; // 4 хвилини бою - далі вважаємо нічиєю за часом
const CHUNK_MS = 30; // скільки рахувати між оновленнями сторінки

/** Детермінований генератор для відтворення бою за сідом */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, list) => list[Math.floor(rng() * list.length)];
const int = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

/** Таймінг кадрів пристрою: рівні 60 FPS або рвані кадри з підвисаннями */
const FRAME_PROFILES = {
  steady: () => () => 1000 / 60,
  jittery: (rng) => () => {
    const r = rng();
    if (r < 0.05) return int(rng, 150, 400); // підвисання (обріжеться до 200 мс)
    if (r < 0.3) return int(rng, 30, 70); // повільні кадри: кілька тіків за кадр
    return int(rng, 8, 25);
  },
};

// ---------- Генерація бою ----------

function unitBaseConfig(configLoader, unitType) {
  const info = configLoader.getUnitInfo(unitType);
  if (!info) return null;
  const races = configLoader.racesConfig;
  if (info.race === "war_machines") return races.war_machines[unitType];
  return races[info.race].units[info.tier][info.baseKey || unitType];
}

function unitPool(configLoader, race) {
  return Object.entries(configLoader.unitLookup)
    .filter(([, info]) => (race === "all" ? true : info.race === race))
    .map(([key]) => key);
}

/** Випадкова армія гравця у форматі БД (serializeObjectsForDB) */
function randomArmy(rng, ctx, configLoader, rules, isCreator) {
  const races = Object.keys(configLoader.racesConfig).filter((r) => r !== "war_machines");
  const race = rng() < 0.2 ? "all" : pick(rng, races);
  const pool = unitPool(configLoader, race);
  const grid = new GridManager(ctx, GRID);
  const mid = Math.floor(GRID.cols / 2);
  const army = {};
  const placed = [];
  const count = int(rng, 2, 10);

  for (let i = 0; i < count; i++) {
    const unitType = pick(rng, pool);
    const cfg = unitBaseConfig(configLoader, unitType);
    if (!cfg) continue;
    const shape = {
      gridWidth: cfg.gridWidth || 1,
      gridHeight: cfg.gridHeight || 1,
      expansionDirection: cfg.expansionDirection || "bottomRight",
    };
    // Зона розстановки як у GameManager.canPlaceUnitAt, ближче до центру поля
    for (let attempt = 0; attempt < 40; attempt++) {
      const col = isCreator ? int(rng, 12, mid - 1) : int(rng, mid, GRID.cols - 13);
      const row = int(rng, GRID.skyRows, GRID.rows - 1);
      const left = shape.expansionDirection.endsWith("Left") ? col - (shape.gridWidth - 1) : col;
      const right = left + shape.gridWidth - 1;
      if (isCreator ? right >= mid : left < mid) continue;
      if (!grid.canPlaceAt(shape, col, row)) continue;
      const top = shape.expansionDirection.startsWith("top") ? row - (shape.gridHeight - 1) : row;
      for (let r = top; r < top + shape.gridHeight; r++)
        for (let c = left; c <= right; c++) grid.grid[r][c].occupied = true;
      (army[unitType] ||= []).push([col, row]);
      placed.push({ unitType, pos: army[unitType][army[unitType].length - 1] });
      break;
    }
  }

  // Іноді - група з наказом рухатись у точку
  if (placed.length >= 2 && rng() < 0.35) {
    const groupId = 1;
    const size = int(rng, 2, Math.min(4, placed.length));
    for (const p of placed.slice(0, size)) p.pos.push(groupId);
    army._groups = {
      [groupId]: {
        actionPriorities: rng() < 0.5 ? ["move", "attack"] : ["attack", "move"],
        moveTarget: [int(rng, 5, GRID.cols - 6), int(rng, GRID.skyRows, GRID.rows - 1)],
      },
    };
  }

  // Герой свого міста з випадковим рівнем, навичками й закляттями
  const heroRace = race === "all" ? pick(rng, races) : race;
  const heroes = rules.heroesForRace(heroRace);
  if (heroes.length && rng() < 0.8) {
    const [heroId] = pick(rng, heroes);
    const hero = rules.newHeroState(heroId);
    hero.level = int(rng, 1, 20);
    hero.xp = rules.heroRules.levelXp?.[hero.level - 1] ?? 0;
    const primary = ["attack", "defense", "power", "knowledge"];
    for (let i = 1; i < hero.level; i++) hero.primary[pick(rng, primary)]++;
    const skillIds = Object.keys(rules.skills);
    for (let i = 0; i < int(rng, 0, 5); i++) {
      const s = pick(rng, skillIds);
      hero.skills[s] = Math.min(3, (hero.skills[s] || 0) + 1);
    }
    const stats = rules.heroStats(hero);
    const learnable = Object.keys(rules.spells).filter((id) => rules.canLearn(stats, rules.spells[id]));
    for (let i = 0; i < int(rng, 0, 4); i++) {
      const sp = pick(rng, learnable);
      if (sp && !hero.spells.includes(sp)) hero.spells.push(sp);
    }
    army._hero = hero;
  }
  return { race, army };
}

export function generateBattle(seed, ctx, configLoader, rules) {
  const rng = mulberry32(seed);
  const p1 = randomArmy(rng, ctx, configLoader, rules, true);
  const p2 = randomArmy(rng, ctx, configLoader, rules, false);
  return {
    seed,
    p1: p1.army,
    p2: p2.army,
    races: [p1.race, p2.race],
    // пауза до старту бою в кожного гравця (мережеві очікування в startGame), мс
    preBattleMs: [int(rng, 0, 3000), int(rng, 0, 3000)],
    timingSeed: Math.floor(rng() * 2 ** 31),
  };
}

// ---------- Світ одного гравця ----------

export class SimWorld {
  constructor(shared, isCreator) {
    this.isCreator = isCreator;
    this.canvas = shared.canvas;
    this.configLoader = shared.configLoader;
    this.spriteLoader = shared.spriteLoader;
    this.progressionRules = shared.rules;
    this.gridManager = new GridManager(shared.ctx, GRID);
    this.objectManager = new ObjectManager(shared.ctx, this.gridManager, this.configLoader, this.spriteLoader);
    this.objectManager.isCreator = isCreator;
    this.objectManager.rules = shared.rules;
    this.objectManager.gameManager = this;
    this.objectManager.effectManager.effectsConfig = shared.effectsConfig;
    this.actionManager = new ActionManager(this.objectManager);
    this.spellManager = new SpellManager(this);
    // у кожного світу свій стан перків (лічильники, отрута), дані спільні
    this.perkSystem = new PerkSystem(shared.perksData || {});
    this.perkSystem.gameManager = this;
    this.objectManager.perks = this.perkSystem;

    // стан циклу, як у GameManager
    this.moveTimeStep = MOVE_TIME_STEP;
    this.fixedTimeStep = MOVE_TIME_STEP * 3;
    this.moveAccumulator = 0;
    this.animationTickCounter = 0;
    this.isRunning = true;
    this.isPaused = true;
    this.isBattleInProgress = false;
    this.battleEndProcessing = false;
    this.debugMode = false;
    this.outcome = null;
    this.tick = 0;
    this.afterTick = null;
  }

  checkBattleEndDeterministic() {
    const outcome = battleOutcome(this.objectManager);
    if (!outcome) return;
    this.battleEndProcessing = true;
    this.isBattleInProgress = false;
    this.outcome = outcome;
  }

  /** Знімок стану після тіку: за командами, не за «свої/чужі» */
  snapshot() {
    const om = this.objectManager;
    const units = [...om.objects, ...om.enemyObjects].sort((a, b) => a.id - b.id);
    const lines = units.map((u) =>
      [
        `#${u.id} ${u.unitType} t${u.team}`,
        `cell ${u.gridCol},${u.gridRow}`,
        `xy ${u.x?.toFixed(3)},${u.y?.toFixed(3)}`,
        `hp ${Math.round(u.health * 1000) / 1000}${u.isDead ? " dead" : ""}`,
        `anim ${u.animator?.activeAnimation?.name}:${u.animator?.frameIndex}`,
        `atk ${u.isAttacking ? u.attackTarget?.id ?? "-" : "no"} cd ${Math.round(u.attackCooldown || 0)}`,
        `move ${u.isMoving ? 1 : 0} shots ${u.remainingShots ?? "-"}`,
        `act ${u.canAct ? 1 : 0} def ${u.defense} max ${u.maxHealth}`,
      ].join(" | ")
    );
    for (const p of [...om.particles].sort((a, b) => a.id - b.id)) {
      lines.push(`particle ${p.id} t${p.sourceTeam} xy ${p.x?.toFixed(3)},${p.y?.toFixed(3)}`);
    }
    for (const c of [...this.spellManager.casters].sort((a, b) => a.team - b.team)) {
      lines.push(`hero t${c.team} ${c.stats.id} mana ${c.mana} next ${c.nextCastTick}`);
    }
    return lines.join("\n");
  }

  /** Створює юнітів з даних БД так само, як loadObjects у грі */
  async load(battle) {
    const own = this.isCreator ? battle.p1 : battle.p2;
    const enemy = this.isCreator ? battle.p2 : battle.p1;
    await this.objectManager.loadFromData(own, enemy);
    for (const u of [...this.objectManager.objects, ...this.objectManager.enemyObjects]) {
      u.setLookDirectionByTeam();
    }
    this.objectManager.updateGridWithAllObjects();
  }
}

// ---------- Прогін бою ----------

/**
 * Проганяє світ так само, як startGame: мережеві очікування (цикл крутиться на паузі), потім бій.
 * onTick повертає false, щоб зупинити прогін. chunkMs - як часто віддавати керування сторінці
 * (лише для чуйності браузера; боти в Node передають Infinity, на бій це не впливає).
 */
export async function runWorld(world, frameDelta, preBattleMs, onTick, shouldStop, chunkMs = CHUNK_MS) {
  world.isBattleInProgress = true;
  let waited = 0;
  while (waited < preBattleMs) {
    const dt = frameDelta();
    waited += dt;
    advanceSimulation(world, dt);
  }
  // кінець startGame: лічильники з нуля, зняли паузу, скинули стан атак, герої готові
  resetBattleClock(world);
  world.isPaused = false;
  resetUnitsForBattle(world.objectManager);
  world.spellManager.startBattle();
  world.perkSystem.startBattle();

  let stopped = false;
  let finished = false;
  world.afterTick = () => {
    // тіки, дораховані в тому ж кадрі після кінця бою, на результат уже не впливають
    if (finished) return;
    if (world.outcome) finished = true;
    world.tick++;
    if (onTick(world) === false) {
      stopped = true;
      world.isRunning = false;
    }
  };
  let sliceStart = performance.now();
  while (!stopped && !world.outcome && world.tick < MAX_BATTLE_TICKS) {
    advanceSimulation(world, frameDelta());
    if (performance.now() - sliceStart > chunkMs) {
      await new Promise((r) => setTimeout(r, 0));
      if (shouldStop()) return "stopped";
      sliceStart = performance.now();
    }
  }
  return stopped ? "diverged" : world.outcome ? "ended" : "timeout";
}

/** Перший рядок, де знімки різняться, з сусідніми рядками для контексту */
function diffSnapshots(a, b) {
  const la = a.split("\n");
  const lb = b.split("\n");
  const rows = [];
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) rows.push({ a: la[i] ?? "(немає)", b: lb[i] ?? "(немає)" });
  }
  return rows;
}

/**
 * Один бій: світ A (творець) повністю, потім світ B (гість) з порівнянням на кожному тіку.
 * options: { differentTiming, differentPause } - які відмінності між пристроями моделювати.
 */
export async function runBattle(shared, battle, options, shouldStop) {
  const timingRng = mulberry32(battle.timingSeed);
  const profileA = FRAME_PROFILES.steady(timingRng);
  const profileB = options.differentTiming
    ? FRAME_PROFILES.jittery(timingRng)
    : FRAME_PROFILES.steady(timingRng);
  const pauseA = options.differentPause ? battle.preBattleMs[0] : 0;
  const pauseB = options.differentPause ? battle.preBattleMs[1] : 0;

  const a = new SimWorld(shared, true);
  await a.load(battle);
  const snapshotsA = [];
  const resA = await runWorld(a, profileA, pauseA, (w) => snapshotsA.push(w.snapshot()), shouldStop);
  if (resA === "stopped") return { status: "stopped" };

  const b = new SimWorld(shared, false);
  await b.load(battle);
  let divergence = null;
  const resB = await runWorld(
    b,
    profileB,
    pauseB,
    (w) => {
      const expected = snapshotsA[w.tick - 1];
      const actual = w.snapshot();
      if (expected === actual) return true;
      divergence = {
        tick: w.tick,
        diff: expected === undefined ? [{ a: "(бій уже закінчився)", b: "бій триває" }] : diffSnapshots(expected, actual),
      };
      return false;
    },
    shouldStop
  );
  if (resB === "stopped") return { status: "stopped" };

  if (!divergence && a.tick !== b.tick) {
    divergence = { tick: Math.min(a.tick, b.tick) + 1, diff: [{ a: `кінець на тіку ${a.tick}`, b: `кінець на тіку ${b.tick}` }] };
  }
  // переможець у термінах команд: у творця «свої» - команда 1, у гостя - команда 2
  const winnerTeam = (w, creator) =>
    w.outcome?.winnerId === "current_player" ? (creator ? 1 : 2) : w.outcome?.winnerId === "other_player" ? (creator ? 2 : 1) : 0;
  if (!divergence && winnerTeam(a, true) !== winnerTeam(b, false)) {
    divergence = { tick: a.tick, diff: [{ a: `переможець: команда ${winnerTeam(a, true)}`, b: `переможець: команда ${winnerTeam(b, false)}` }] };
  }
  return {
    status: divergence ? "desync" : "ok",
    ticks: a.tick,
    units: a.objectManager.objects.length + a.objectManager.enemyObjects.length,
    winner: winnerTeam(a, true),
    timeout: resA === "timeout",
    divergence,
  };
}

/** Спільні для обох світів конфіги (як у GameManager.start) */
export async function loadShared() {
  const baseUrl = window.location.hostname.includes("github.io") ? "https://madestavich.github.io/stratega" : "";
  const canvas = document.createElement("canvas");
  canvas.width = GRID.pixelWidth;
  canvas.height = GRID.pixelHeight;
  const ctx = canvas.getContext("2d");
  const configLoader = new ConfigLoader();
  const spriteLoader = new SpriteLoader(configLoader);
  await configLoader.loadRacesConfig();
  const rules = await ProgressionRules.load(baseUrl);
  const perksData = { units: (await PerkSystem.load(baseUrl)).units };
  rules.setRaces(configLoader.racesConfig);
  // ефекти завантажуються раз і спільні для світів
  const probe = new ObjectManager(ctx, new GridManager(ctx, GRID), configLoader, spriteLoader);
  await probe.effectManager.loadEffectsConfig();
  await spriteLoader.loadRaceSprites("all");
  return { canvas, ctx, configLoader, spriteLoader, rules, perksData, effectsConfig: probe.effectManager.effectsConfig };
}
