/**
 * Каталог магазину для бота: усе, що можна купити, з ціною й ознаками для рішень (game/bot/bot.js).
 * Ним користуються і гра проти бота в кімнаті (game/bot/roomBot.js), і навчання ботів (bots/).
 */

// Значення за замовчуванням з server/room.php (create_room)
export const GAME_DEFAULTS = { startingMoney: 1000, roundIncome: 200, maxUnitLimit: 40 };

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

const TIERS = { tier_one: 1, tier_two: 2, tier_three: 3, tier_four: 4, war_machines: 0 };

/** Каталог: усе, що бот може купити, з ціною і ознаками для рішень */
export function buildCatalog(engine) {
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
