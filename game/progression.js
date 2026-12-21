/**
 * Прокачка за концепцією Heroes 3: юніти 2 рівня, герої з класами й навичками, школи магії.
 *
 * Стан кожного гравця (ArmyProgress) зберігається разом з його юнітами
 * в player*_objects у службових ключах:
 *   _unlocked: ["pikeman", ...]  - базові юніти, для яких відкрито 2 рівень
 *   _hero: { id, v, xp, level, primary, skills, spells, disabled, offers }
 * Юніт 2 рівня зберігається під власним ключем (спрайт покращеної істоти, напр. "halberdier"),
 * тому рівень у кожного юніта свій. Зміни сервера/БД не потрібні, обидва клієнти
 * бачать однаковий стан і бій лишається детермінованим.
 */

const STAT_KEYS = ["health", "attackDamage", "attackSpeed", "moveSpeed"];
export const PRIMARY = ["attack", "defense", "power", "knowledge"];
export const SKILL_LEVEL_NAMES = ["", "Basic", "Advanced", "Expert"];
export const SCHOOLS = { air: "air_magic", earth: "earth_magic", fire: "fire_magic", water: "water_magic" };

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function pickWeighted(entries, rng) {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  if (total <= 0) return null;
  let r = rng() * total;
  for (const [key, w] of entries) {
    r -= w;
    if (r < 0) return key;
  }
  return entries[entries.length - 1][0];
}

/** Значення за рівнем майстерності: масив [basic, advanced, expert] або одне число */
function byTier(value, tier) {
  return Array.isArray(value) ? value[Math.min(tier, value.length - 1)] : value;
}

/**
 * Множник характеристики: > 1 завжди означає "краще" для власника юніта.
 * attackSpeed у грі - це пауза між атаками в секундах, тому її ділимо.
 */
export function scaleStat(key, value, multiplier) {
  if (key === "health") return Math.round(value * multiplier);
  if (key === "attackSpeed") return Math.round((value / multiplier) * 100) / 100;
  return round1(value * multiplier);
}

export class ProgressionRules {
  constructor(progression, heroes, spells, skills) {
    this.progression = progression || {};
    // heroes.json: { classes, heroes }; старий формат - одразу мапа героїв
    const h = heroes || {};
    this.classes = h.classes || {};
    this.heroes = h.heroes || (h.classes ? {} : h);
    this.spells = spells || {};
    this.skills = skills || {};
    this.upgrade = this.progression.unitUpgrade || {};
    this.heroRules = this.progression.hero || {};
    this.magic = this.progression.magic || {};
    this.unitNames = {}; // ключ юніта 1 рівня → [назва 1 рівня, назва 2 рівня]
  }

  /** Назви істот для тексту спеціальностей (races.json) */
  setRaces(races) {
    const format = (key) =>
      key
        .split("_")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
    const add = (units) => {
      for (const [key, unit] of Object.entries(units || {})) {
        this.unitNames[key] = [format(key), unit.upgrade?.name || null];
      }
    };
    for (const [race, data] of Object.entries(races || {})) {
      if (race === "war_machines") add(data);
      else Object.values(data.units || {}).forEach(add);
    }
  }

  /**
   * Бонус спеціальності на істоту, як у Heroes 3: юніт 1 і 2 рівня отримує +1 до швидкості
   * і +5% до атаки й захисту за кожні step рівнів героя (step - рівень істоти в Heroes 3),
   * з округленням вгору. Повертає null, якщо спеціальність не на цей юніт.
   */
  creatureBonus(heroStats, unitKey) {
    const spec = heroStats?.specialty;
    if (spec?.type !== "creature" || spec.unit !== unitKey) return null;
    const rules = this.heroRules.creatureSpecialty || {};
    const steps = Math.ceil((heroStats.level || 1) / (spec.step || 1));
    return { percent: (rules.percent ?? 5) * steps, moveSpeed: rules.moveSpeed ?? 2.5 };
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
    const [progression, heroes, spells, skills] = await Promise.all([
      get("progression"),
      get("heroes"),
      get("spells"),
      get("skills"),
    ]);
    return new ProgressionRules(progression, heroes, spells, skills);
  }

  // ---------- Юніти ----------

  /** Чи має юніт 2 рівень (покращену істоту зі своїм спрайтом) */
  hasLevel2(baseConfig) {
    return !!baseConfig?.upgrade?.spriteKey;
  }

  /**
   * Ключ юніта 2 рівня. Зазвичай це ключ спрайта покращеної істоти ("halberdier"),
   * а якщо такий ключ уже зайнятий окремим юнітом у races.json - "<база>__2".
   */
  static level2Key(baseKey, baseConfig, isTakenAsBase = () => false) {
    const sk = baseConfig?.upgrade?.spriteKey;
    if (!sk) return null;
    return isTakenAsBase(sk) ? `${baseKey}__2` : sk;
  }

  unitCost(baseConfig, level = 1) {
    const base = baseConfig?.cost || 0;
    if (level < 2) return base;
    const up = baseConfig.upgrade || {};
    return up.cost ?? Math.round((base * (this.upgrade.fallbackCostMultiplier ?? 1.25)) / 5) * 5;
  }

  /** Разова плата за відкриття 2 рівня в меню */
  unlockCost(baseConfig) {
    const up = baseConfig?.upgrade || {};
    if (up.unlockCost) return up.unlockCost;
    const m = this.upgrade.unlockCostMultiplier ?? 2;
    return Math.round((this.unitCost(baseConfig, 2) * m) / 10) * 10;
  }

  /** Доплата за покращення юніта 1 рівня, що вже стоїть на полі */
  upgradeDiff(baseConfig) {
    return Math.max(0, this.unitCost(baseConfig, 2) - this.unitCost(baseConfig, 1));
  }

  /** Конфіг юніта для рівня (1 або 2). Завжди повертає копію. */
  levelConfig(baseConfig, level = 1) {
    const cfg = deepClone(baseConfig);
    cfg.level = level;
    delete cfg.upgrade;
    if (level < 2 || !this.hasLevel2(baseConfig)) {
      cfg.level = 1;
      return cfg;
    }

    const up = baseConfig.upgrade || {};
    // Явні характеристики покращеної істоти (з довідника) - без загальних множників
    const mult = up.statMultipliers || (up.stats ? {} : this.upgrade.fallbackStatMultipliers || {});
    for (const key of STAT_KEYS) {
      if (cfg[key] !== undefined && mult[key]) cfg[key] = scaleStat(key, cfg[key], mult[key]);
    }
    if (cfg.bulletConfig && mult.bulletDamage) {
      cfg.bulletConfig.bulletDamage = round1(cfg.bulletConfig.bulletDamage * mult.bulletDamage);
    }
    // Явні значення з races.json мають пріоритет
    for (const [key, value] of Object.entries(up.stats || {})) {
      if (key === "bulletDamage" && cfg.bulletConfig) cfg.bulletConfig.bulletDamage = value;
      else cfg[key] = value;
    }
    // Снаряд покращеної істоти: доповнює або вмикає стрільбу (куля Магога, стрільба Титана)
    if (up.bulletConfig) cfg.bulletConfig = { ...(cfg.bulletConfig || {}), ...deepClone(up.bulletConfig) };
    cfg.cost = this.unitCost(baseConfig, 2);
    if (up.name) cfg.displayName = up.name;
    if (up.spriteKey) cfg.spriteKey = up.spriteKey;
    return cfg;
  }

  // ---------- Герої: стан ----------

  heroDef(id) {
    return this.heroes[id] || null;
  }

  classOf(heroDef) {
    return (heroDef && this.classes[heroDef.class]) || null;
  }

  /** Герої, яких може найняти гравець цієї раси (обидва класи фракції; "all" - усі) */
  heroesForRace(race) {
    return Object.entries(this.heroes).filter(([, def]) => {
      if (!race || race === "all") return true;
      const cls = this.classOf(def);
      return !cls || cls.faction === race;
    });
  }

  /** Новий стан найнятого героя */
  newHeroState(heroId) {
    const def = this.heroDef(heroId);
    if (!def) return null;
    const cls = this.classOf(def);
    const primary = {};
    for (const k of PRIMARY) primary[k] = cls?.start?.[k] ?? def.base?.[k] ?? 0;
    return {
      id: heroId,
      v: 2,
      xp: 0,
      level: 1,
      primary,
      skills: { ...(def.startSkills || {}) },
      spells: (def.startSpells || []).filter((s) => this.spells[s]),
      disabled: [],
      offers: [],
    };
  }

  /**
   * Приводить збережений стан героя до поточного формату.
   * Старі збереження (без класів і навичок) починають з 1 рівня свого класу,
   * вивчені закляття, що є і тепер, залишаються.
   */
  normalizeHero(state) {
    if (!state || !this.heroDef(state.id)) return state;
    if (state.v === 2 && state.primary) return state;
    const fresh = this.newHeroState(state.id);
    const renamed = { heal: "cure" };
    for (const s of state.spells || []) {
      const id = renamed[s] || s;
      if (this.spells[id] && !fresh.spells.includes(id)) fresh.spells.push(id);
    }
    fresh.disabled = (state.disabled || []).map((s) => renamed[s] || s).filter((s) => this.spells[s]);
    Object.assign(state, fresh);
    return state;
  }

  heroLevel(xp = 0) {
    const table = this.heroRules.levelXp || [0, 1000, 2000, 3200, 4600, 6200, 8000, 10000];
    let level = 1;
    for (let i = 1; i < table.length; i++) if (xp >= table[i]) level = i + 1;
    return level;
  }

  /** Скільки XP треба до наступного рівня (null - максимальний рівень) */
  nextLevelXp(level) {
    const table = this.heroRules.levelXp || [];
    return level < table.length ? table[level] : null;
  }

  /** Досвід за бій: здоров'я знищених ворожих юнітів (+ Навчання) */
  battleXp(killedHp, heroState) {
    const stats = this.heroStats(heroState);
    const learning = stats ? this.skillEffect(stats, "learning") : 0;
    return Math.round((killedHp || 0) * (this.heroRules.xpPerKilledHp ?? 1) * (1 + learning / 100));
  }

  /**
   * Додає досвід. За кожен новий рівень: +1 до первинної навички (шанс за класом)
   * і пропозиція двох вторинних навичок на вибір. rng можна підставити для тестів.
   * Повертає кількість нових рівнів.
   */
  gainXp(state, amount, rng = Math.random) {
    if (!state) return 0;
    this.normalizeHero(state);
    state.xp = (state.xp || 0) + Math.max(0, Math.round(amount || 0));
    const target = this.heroLevel(state.xp);
    let gained = 0;
    while ((state.level || 1) < target) {
      state.level = (state.level || 1) + 1;
      gained++;
      const key = this.rollPrimary(state, rng);
      if (key) state.primary[key] = (state.primary[key] || 0) + 1;
      const offer = this.makeSkillOffer(state, rng);
      if (offer.length) {
        state.offers = state.offers || [];
        state.offers.push(offer);
      }
    }
    return gained;
  }

  rollPrimary(state, rng) {
    const cls = this.classOf(this.heroDef(state.id));
    const chances = (state.level <= 9 ? cls?.growthLow : cls?.growthHigh) || {
      attack: 25,
      defense: 25,
      power: 25,
      knowledge: 25,
    };
    return pickWeighted(PRIMARY.map((k) => [k, chances[k] || 0]), rng);
  }

  /** Дві навички на вибір: покращення наявної і нова (за вагами класу), як у Heroes 3 */
  makeSkillOffer(state, rng = Math.random) {
    const cls = this.classOf(this.heroDef(state.id));
    const weights = cls?.skillWeights || {};
    const owned = state.skills || {};
    // уже запропоновані, але ще не вибрані навички не пропонуємо вдруге
    const pending = new Set((state.offers || []).flat());
    const all = Object.keys(this.skills);
    const w = (id) => Math.max(1, weights[id] ?? 1);
    const upgradable = all.filter((id) => owned[id] && owned[id] < 3 && !pending.has(id));
    const ownedCount = Object.keys(owned).length + [...pending].filter((id) => !owned[id]).length;
    const maxSkills = this.heroRules.maxSkills ?? 8;
    const fresh =
      ownedCount < maxSkills
        ? all.filter((id) => !owned[id] && !pending.has(id) && (weights[id] ?? 1) > 0)
        : [];

    const offer = [];
    const first = upgradable.length
      ? pickWeighted(upgradable.map((id) => [id, w(id)]), rng)
      : pickWeighted(fresh.map((id) => [id, w(id)]), rng);
    if (first) offer.push(first);
    const restFresh = fresh.filter((id) => id !== first);
    const restUp = upgradable.filter((id) => id !== first);
    const second = restFresh.length
      ? pickWeighted(restFresh.map((id) => [id, w(id)]), rng)
      : pickWeighted(restUp.map((id) => [id, w(id)]), rng);
    if (second) offer.push(second);
    return offer;
  }

  /** Вибір навички з найстарішої пропозиції */
  chooseSkill(state, skillId) {
    const offer = state?.offers?.[0];
    if (!offer || !offer.includes(skillId)) return false;
    state.skills = state.skills || {};
    state.skills[skillId] = Math.min(3, (state.skills[skillId] || 0) + 1);
    state.offers.shift();
    return true;
  }

  // ---------- Герої: характеристики ----------

  skillLevel(statsOrState, skillId) {
    return statsOrState?.skills?.[skillId] || 0;
  }

  /** Числовий ефект вторинної навички з урахуванням спеціальності героя */
  skillEffect(stats, skillId) {
    const lvl = this.skillLevel(stats, skillId);
    const def = this.skills[skillId];
    if (!lvl || !def) return 0;
    let v = def.values?.[lvl - 1] ?? 0;
    const spec = stats.specialty;
    if (spec?.type === "skill" && spec.skill === skillId) {
      v = v * (1 + ((spec.perLevel ?? 5) * (stats.level || 1)) / 100);
    }
    return Math.round(v * 10) / 10;
  }

  specialtyText(def) {
    const s = def?.specialty || {};
    if (s.type === "skill") {
      const name = this.skills[s.skill]?.name || s.skill;
      return `${name}: +${s.perLevel ?? 5}% до бонусу навички за кожен рівень героя`;
    }
    if (s.type === "spell") {
      const name = this.spells[s.spell]?.name || s.spell;
      return `${name}: +${s.perLevel ?? 3}% до сили закляття за кожен рівень героя`;
    }
    if (s.type === "gold") return `+${s.percent ?? 15}% до доходу за раунд`;
    if (s.type === "creature") {
      const names = (this.unitNames[s.unit] || [s.unit]).filter(Boolean).join(" і ");
      const percent = this.heroRules.creatureSpecialty?.percent ?? 5;
      const step = s.step || 1;
      const every = step === 1 ? "кожен рівень" : `кожні ${step} ${step < 5 ? "рівні" : "рівнів"}`;
      return `${names}: +1 до швидкості, +${percent}% до атаки й захисту за ${every} героя`;
    }
    return s.text || "";
  }

  /** Підсумкові характеристики героя */
  heroStats(heroState) {
    if (!heroState || !this.heroDef(heroState.id)) return null;
    const state = this.normalizeHero(heroState);
    const def = this.heroDef(state.id);
    const cls = this.classOf(def);
    const level = state.level || 1;
    const p = state.primary || {};
    const stats = {
      id: state.id,
      name: def.name,
      heroClass: def.class || null,
      portrait: def.portrait || null,
      title: cls?.title || def.title || "",
      className: cls?.name || "",
      kind: cls?.kind || "",
      level,
      xp: state.xp || 0,
      attack: p.attack || 0,
      defense: p.defense || 0,
      power: Math.max(1, p.power || 0),
      knowledge: p.knowledge || 0,
      skills: { ...(state.skills || {}) },
      specialty: def.specialty || {},
      specialtyText: this.specialtyText(def),
    };
    const intelligence = this.skillEffect(stats, "intelligence");
    stats.mana = Math.round(
      stats.knowledge * (this.heroRules.manaPerKnowledge ?? 10) * (1 + intelligence / 100)
    );
    const wisdom = this.skillLevel(stats, "wisdom");
    stats.maxSpellLevel = wisdom
      ? this.skills.wisdom?.values?.[wisdom - 1] ?? 2 + wisdom
      : this.magic.baseMaxSpellLevel ?? 2;
    return stats;
  }

  /**
   * Бонуси героя до юніта (на копії конфігу), як у Heroes 3:
   * атака й захист героя додаються до атаки й захисту юніта (див. game_objects/combat.js),
   * Напад/Стрільба/Бронювання/Опір - відсотки навичок.
   */
  applyHeroBonuses(cfg, heroStats) {
    if (!heroStats) return cfg;
    // Спеціальність на істоту - від власних атаки й захисту юніта, до бонусу героя
    const creature = this.creatureBonus(heroStats, cfg.objectType);
    if (creature) {
      cfg.attack = (cfg.attack || 0) + Math.ceil(((cfg.attack || 0) * creature.percent) / 100);
      cfg.defense = (cfg.defense || 0) + Math.ceil(((cfg.defense || 0) * creature.percent) / 100);
      if (cfg.moveSpeed !== undefined) cfg.moveSpeed = round1(cfg.moveSpeed + creature.moveSpeed);
    }
    cfg.attack = (cfg.attack || 0) + heroStats.attack;
    cfg.defense = (cfg.defense || 0) + heroStats.defense;
    const offense = this.skillEffect(heroStats, "offense");
    const archery = this.skillEffect(heroStats, "archery");
    const armorer = this.skillEffect(heroStats, "armorer");
    const resistance = this.skillEffect(heroStats, "resistance");

    if (cfg.attackDamage !== undefined) {
      const pct = cfg.isRanged ? 0 : offense;
      cfg.attackDamage = round1(cfg.attackDamage * (1 + pct / 100));
    }
    if (cfg.bulletConfig?.bulletDamage !== undefined) {
      cfg.bulletConfig.bulletDamage = round1(
        cfg.bulletConfig.bulletDamage * (1 + archery / 100)
      );
    }
    cfg.damageTaken = Math.round((cfg.damageTaken ?? 1) * (1 - armorer / 100) * 1000) / 1000;
    cfg.spellDamageTaken =
      Math.round((cfg.spellDamageTaken ?? 1) * (1 - resistance / 100) * 1000) / 1000;
    return cfg;
  }

  /** Додаткове золото за раунд від героя (Маєтки, спеціальність) */
  heroIncome(heroStats, roundIncome) {
    if (!heroStats) return 0;
    let pct = this.skillEffect(heroStats, "estates");
    if (heroStats.specialty?.type === "gold") pct += heroStats.specialty.percent ?? 15;
    return Math.round(((roundIncome || 0) * pct) / 100);
  }

  // ---------- Магія ----------

  learnCost(spell) {
    if (spell?.learnCost) return spell.learnCost;
    const table = this.magic.learnCostByLevel || [150, 300, 500, 800, 1200];
    return table[Math.min(table.length, spell?.level || 1) - 1];
  }

  /** Рівень навички школи закляття (0-3); для "усіх шкіл" - найкраща */
  spellMastery(stats, spell) {
    if (!stats || !spell) return 0;
    if (spell.school === "all") {
      return Math.max(0, ...Object.values(SCHOOLS).map((s) => this.skillLevel(stats, s)));
    }
    return this.skillLevel(stats, SCHOOLS[spell.school]);
  }

  /** Індекс ефекту: 0 - Basic (і без навички), 1 - Advanced, 2 - Expert */
  spellTier(stats, spell) {
    return Math.max(0, this.spellMastery(stats, spell) - 1);
  }

  spellCost(stats, spell) {
    const mana = spell?.mana;
    if (!Array.isArray(mana)) return mana || 0;
    return this.spellMastery(stats, spell) > 0 ? mana[1] : mana[0];
  }

  canLearn(stats, spell) {
    return !!stats && !!spell && spell.level <= stats.maxSpellLevel;
  }

  /** Шкода або лікування закляття з урахуванням сили, Чаклунства і спеціальності */
  spellValue(spell, stats, spellId) {
    if (!spell) return 0;
    if (typeof stats === "number") stats = { power: stats, level: 1, skills: {} };
    stats = stats || { power: 1, level: 1, skills: {} };
    const tier = this.spellTier(stats, spell);
    let v = byTier(spell.base || 0, tier) + (byTier(spell.perPower, tier) || 0) * (stats.power || 0);
    // Виклик елементалів: (сила × 2/3/4) істот Heroes 3 -> кілька наших юнітів
    if (spell.type === "summon") {
      return Math.max(1, Math.min(this.magic.summonMaxUnits ?? 5, Math.round(v / (this.magic.summonCreaturesPerUnit ?? 5))));
    }
    if (spell.type === "damage") {
      v *= this.magic.spellDamageScale ?? 1;
      v *= 1 + this.skillEffect(stats, "sorcery") / 100;
    } else if (spell.type === "heal" || spell.type === "resurrect") {
      v *= this.magic.healScale ?? 1;
    }
    const spec = stats.specialty;
    if (spec?.type === "spell" && spellId && spec.spell === spellId) {
      v *= 1 + ((spec.perLevel ?? 3) * (stats.level || 1)) / 100;
    }
    return Math.round(v);
  }

  /** Тривалість чар у секундах: 1 раунд за 1 очко сили магії */
  spellDuration(stats, spell = null) {
    const perRound = this.magic.roundSeconds ?? 4;
    // Шаленство, Берсерк: фіксовано N раундів, а не 1 раунд за 1 силу
    if (spell?.durationRounds) return spell.durationRounds * perRound;
    return Math.max(this.magic.minDurationSeconds ?? 4, (stats?.power || 1) * perRound);
  }

  spellDescription(spellId, stats) {
    const s = this.spells[spellId];
    if (!s) return "";
    if (typeof stats === "number") stats = { power: stats, level: 1, skills: {} };
    const tier = this.spellTier(stats, s);
    const text = byTier(s.description || "", tier);
    return text
      .replace("{value}", this.spellValue(s, stats, spellId))
      .replace("{duration}", this.spellDuration(stats, s));
  }
}

/** Стан прокачки одного гравця */
export class ArmyProgress {
  constructor() {
    this.unlocked = new Set(); // базові юніти з відкритим 2 рівнем
    this.legacyUpgrades = []; // старий формат: покращені типи (усі юніти типу були 2 рівня)
    this.hero = null;
  }

  static fromSerialized(objects) {
    const p = new ArmyProgress();
    if (!objects || typeof objects !== "object") return p;
    if (Array.isArray(objects._unlocked)) {
      objects._unlocked.forEach((u) => typeof u === "string" && p.unlocked.add(u));
    }
    if (Array.isArray(objects._upgrades)) {
      // старі збереження: покращення типу = відкритий 2 рівень (юніти перетворює objectManager)
      objects._upgrades.forEach((u) => {
        if (typeof u !== "string") return;
        p.unlocked.add(u);
        p.legacyUpgrades.push(u);
      });
    }
    const h = objects._hero;
    if (h && typeof h === "object" && typeof h.id === "string") {
      const list = (a) => (Array.isArray(a) ? a.filter((s) => typeof s === "string") : []);
      p.hero = {
        id: h.id,
        v: h.v,
        xp: Number(h.xp) || 0,
        level: Number(h.level) || 1,
        primary: h.primary && typeof h.primary === "object" ? { ...h.primary } : undefined,
        skills: h.skills && typeof h.skills === "object" ? { ...h.skills } : {},
        spells: list(h.spells),
        disabled: list(h.disabled),
        offers: Array.isArray(h.offers) ? h.offers.filter(Array.isArray).map(list) : [],
      };
    }
    return p;
  }

  /** Додає службові ключі до об'єкта для збереження в БД */
  writeTo(target) {
    if (this.unlocked.size > 0) target._unlocked = [...this.unlocked].sort();
    if (this.hero) {
      const h = this.hero;
      target._hero = {
        id: h.id,
        v: h.v,
        xp: h.xp,
        level: h.level,
        primary: h.primary,
        skills: h.skills,
        spells: [...(h.spells || [])],
        disabled: [...(h.disabled || [])],
        offers: (h.offers || []).map((o) => [...o]),
      };
    }
    return target;
  }

  isUnlocked(baseKey) {
    return this.unlocked.has(baseKey);
  }

  /** Закляття, які герой кастуватиме в бою, у порядку вивчення */
  activeSpells() {
    if (!this.hero) return [];
    return (this.hero.spells || []).filter((s) => !(this.hero.disabled || []).includes(s));
  }
}
