/**
 * Прокачка: покращення юнітів до 2 рівня, герої, книга заклинань.
 *
 * Стан кожного гравця (ArmyProgress) зберігається разом з його юнітами
 * в player*_objects у службових ключах:
 *   _upgrades: ["pikeman", ...]                      - покращені типи юнітів
 *   _hero: { id, xp, spells: [...], disabled: [...] } - герой і його закляття
 * Тому зміни сервера/БД не потрібні, а обидва клієнти бачать однаковий стан
 * і бій лишається детермінованим.
 */

const STAT_KEYS = ["health", "attackDamage", "attackSpeed", "moveSpeed"];

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

/**
 * Множник характеристики: > 1 завжди означає "краще".
 * attackSpeed у грі - це пауза між атаками в секундах, тому її ділимо.
 */
export function scaleStat(key, value, multiplier) {
  if (key === "health") return Math.round(value * multiplier);
  if (key === "attackSpeed") return Math.round((value / multiplier) * 100) / 100;
  return round1(value * multiplier);
}

export class ProgressionRules {
  constructor(progression, heroes, spells) {
    this.progression = progression || {};
    this.heroes = heroes || {};
    this.spells = spells || {};
    this.upgrade = this.progression.unitUpgrade || {};
    this.heroRules = this.progression.hero || {};
  }

  static async load(baseUrl = "") {
    const get = async (name) => {
      try {
        const res = await fetch(`${baseUrl}/game_configs/${name}.json`);
        return res.ok ? await res.json() : {};
      } catch (e) {
        console.error(`Не вдалося завантажити ${name}.json`, e);
        return {};
      }
    };
    const [progression, heroes, spells] = await Promise.all([
      get("progression"),
      get("heroes"),
      get("spells"),
    ]);
    return new ProgressionRules(progression, heroes, spells);
  }

  // ---------- Юніти ----------

  isUpgradable(tier) {
    const tiers = this.upgrade.upgradableTiers || [
      "tier_one",
      "tier_two",
      "tier_three",
      "tier_four",
    ];
    return tiers.includes(tier);
  }

  /** Ціна разового покращення типу юніта */
  upgradeCost(baseConfig) {
    if (baseConfig.upgrade?.upgradeCost) return baseConfig.upgrade.upgradeCost;
    const m = this.upgrade.upgradeCostMultiplier ?? 3;
    return Math.round(((baseConfig.cost || 100) * m) / 10) * 10;
  }

  /** Конфіг юніта для рівня (1 або 2). Завжди повертає копію. */
  levelConfig(baseConfig, level = 1) {
    const cfg = deepClone(baseConfig);
    cfg.level = level;
    delete cfg.upgrade;
    if (level < 2) return cfg;

    const up = baseConfig.upgrade || {};
    const mult = { ...(this.upgrade.statMultipliers || {}), ...(up.statMultipliers || {}) };
    for (const key of STAT_KEYS) {
      if (cfg[key] !== undefined && mult[key]) cfg[key] = scaleStat(key, cfg[key], mult[key]);
    }
    if (cfg.bulletConfig && mult.bulletDamage) {
      cfg.bulletConfig.bulletDamage = round1(cfg.bulletConfig.bulletDamage * mult.bulletDamage);
    }
    // Явні значення з races.json мають пріоритет
    const stats = up.stats || {};
    for (const [key, value] of Object.entries(stats)) {
      if (key === "bulletDamage" && cfg.bulletConfig) cfg.bulletConfig.bulletDamage = value;
      else cfg[key] = value;
    }
    cfg.cost = up.cost ?? Math.round(((baseConfig.cost || 0) * (this.upgrade.unitCostMultiplier ?? 1.3)) / 5) * 5;
    if (up.name) cfg.displayName = up.name;
    if (up.spriteKey) cfg.spriteKey = up.spriteKey;
    return cfg;
  }

  // ---------- Герої ----------

  heroLevel(xp = 0) {
    const table = this.heroRules.levelXp || [0, 2, 5, 9, 14, 20, 27, 35, 44, 54];
    let level = 1;
    for (let i = 1; i < table.length; i++) if (xp >= table[i]) level = i + 1;
    return level;
  }

  /** Скільки XP треба до наступного рівня (null - максимальний рівень) */
  nextLevelXp(level) {
    const table = this.heroRules.levelXp || [];
    return level < table.length ? table[level] : null;
  }

  /** Підсумкові характеристики героя з урахуванням рівня і спеціальності */
  heroStats(heroState) {
    if (!heroState || !this.heroes[heroState.id]) return null;
    const def = this.heroes[heroState.id];
    const level = this.heroLevel(heroState.xp);
    const stat = (k) => (def.base?.[k] || 0) + Math.floor((def.growth?.[k] || 0) * (level - 1));
    const spec = def.specialty || {};
    let power = stat("power");
    const knowledge = stat("knowledge");
    let mana = knowledge * (this.heroRules.manaPerKnowledge ?? 10);
    if (spec.type === "spellPower") power += spec.value;
    if (spec.type === "mana") mana += spec.value;
    return {
      id: heroState.id,
      name: def.name,
      title: def.title,
      level,
      xp: heroState.xp || 0,
      attack: stat("attack"),
      defense: stat("defense"),
      power,
      knowledge,
      mana,
      specialty: spec,
      maxSpellLevel: Math.min(4, 1 + Math.floor((level - 1) / 2)),
    };
  }

  /** Бонуси героя до юніта (на копії конфігу) */
  applyHeroBonuses(cfg, heroStats) {
    if (!heroStats) return cfg;
    const atkPct = (this.heroRules.attackPercentPerPoint ?? 3) * heroStats.attack;
    const defPct = (this.heroRules.defensePercentPerPoint ?? 3) * heroStats.defense;
    const spec = heroStats.specialty || {};
    let meleePct = atkPct;
    let rangedPct = atkPct;
    let healthPct = defPct;
    let speedPct = 0;
    if (spec.type === "meleeDamage") meleePct += spec.value;
    if (spec.type === "rangedDamage") rangedPct += spec.value;
    if (spec.type === "health") healthPct += spec.value;
    if (spec.type === "moveSpeed") speedPct += spec.value;

    if (cfg.attackDamage !== undefined) {
      cfg.attackDamage = round1(cfg.attackDamage * (1 + (cfg.isRanged ? atkPct : meleePct) / 100));
    }
    if (cfg.bulletConfig?.bulletDamage !== undefined) {
      cfg.bulletConfig.bulletDamage = round1(cfg.bulletConfig.bulletDamage * (1 + rangedPct / 100));
    }
    if (cfg.health !== undefined) cfg.health = Math.round(cfg.health * (1 + healthPct / 100));
    if (cfg.moveSpeed !== undefined && speedPct) cfg.moveSpeed = round1(cfg.moveSpeed * (1 + speedPct / 100));
    return cfg;
  }

  // ---------- Магія ----------

  spellValue(spell, power) {
    return Math.round((spell.base || 0) + (spell.perPower || 0) * (power || 0));
  }

  spellDescription(spellId, power) {
    const s = this.spells[spellId];
    if (!s) return "";
    return (s.description || "")
      .replace("{value}", this.spellValue(s, power))
      .replace("{duration}", s.durationSeconds ?? "");
  }
}

/** Стан прокачки одного гравця */
export class ArmyProgress {
  constructor() {
    this.upgrades = new Set();
    this.hero = null; // { id, xp, spells: [], disabled: [] }
  }

  static fromSerialized(objects) {
    const p = new ArmyProgress();
    if (!objects || typeof objects !== "object") return p;
    if (Array.isArray(objects._upgrades)) {
      objects._upgrades.forEach((u) => typeof u === "string" && p.upgrades.add(u));
    }
    const h = objects._hero;
    if (h && typeof h === "object" && typeof h.id === "string") {
      p.hero = {
        id: h.id,
        xp: Number(h.xp) || 0,
        spells: Array.isArray(h.spells) ? h.spells.filter((s) => typeof s === "string") : [],
        disabled: Array.isArray(h.disabled) ? h.disabled.filter((s) => typeof s === "string") : [],
      };
    }
    return p;
  }

  /** Додає службові ключі до об'єкта для збереження в БД */
  writeTo(target) {
    if (this.upgrades.size > 0) target._upgrades = [...this.upgrades].sort();
    if (this.hero) {
      target._hero = {
        id: this.hero.id,
        xp: this.hero.xp,
        spells: [...this.hero.spells],
        disabled: [...this.hero.disabled],
      };
    }
    return target;
  }

  levelOf(unitType) {
    return this.upgrades.has(unitType) ? 2 : 1;
  }

  /** Закляття, які герой кастуватиме в бою, у порядку вивчення */
  activeSpells() {
    if (!this.hero) return [];
    return this.hero.spells.filter((s) => !this.hero.disabled.includes(s));
  }
}
