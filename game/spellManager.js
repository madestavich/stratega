/**
 * SpellManager - магія героїв у бою.
 *
 * Герой кожного гравця сам кастує вивчені закляття (автокаст), поки вистачає мани:
 * щоразу те закляття й на ту ціль, де користь найбільша (SpellAdvisor). Усе, що впливає на бій, рахується детерміновано:
 *  - update() викликається тільки на анімаційних тіках (12 разів на секунду)
 *    з ігрового циклу, тому каст відбувається на тому самому тіку в обох гравців;
 *  - герої обробляються у фіксованому порядку (команда 1, потім команда 2);
 *  - цілі обираються з живих юнітів, відсортованих за id, за клітинками сітки;
 *  - шкода йде через AttackAction.dealDamage, як у звичайних атаках.
 * Візуальні ефекти (блискавки, написи, HUD) тільки малюються і на бій не впливають.
 */

import { scaleStat } from "./progression.js";
import { Animator, Renderer } from "../import.js";
import { SpellAdvisor, byTier, pickBest } from "./spellAdvisor.js";

const TICKS_PER_SECOND = 12;
// Висота руки героя над ногами (кадри каста Heroes 3): звідти летять закляття
const HERO_HAND_HEIGHT = 85;
// Політ снаряда закляття (тільки візуал): пікселів за мс і мс на кадр
const PROJECTILE_SPEED = 1.5;
const PROJECTILE_FRAME_MS = 60;
// Розряди ланцюгової блискавки: скільки мс видно і як часто мерехтять
const CHAIN_MS = 450;
const CHAIN_FLICKER_MS = 60;
const SCALED_STATS = ["attackSpeed", "moveSpeed", "attackDamage", "bulletDamage"];
// множники отриманої шкоди: менше - краще для власника юніта
const TAKEN_STATS = ["damageTaken", "meleeDamageTaken", "rangedDamageTaken"];
// Стани від чар, що не множать характеристики (див. recalculateUnit)
const SPECIAL_STATS = new Set(["defense", "fireShield", "frenzy", "slayer", "antiMagic", "mirror", "blind", "berserk", "noShoot"]);

export class SpellManager {
  constructor(gameManager) {
    this.gameManager = gameManager;
    this.casters = [];
    this.buffs = [];
    this.visuals = [];
    this.projectiles = [];
    this.chains = [];
    this.tick = 0;
    this.ticksPerSecond = TICKS_PER_SECOND;
    this.active = false;
  }

  get objectManager() {
    return this.gameManager.objectManager;
  }

  get rules() {
    return this.gameManager.progressionRules;
  }

  /** Викликати на початку бою, після завантаження юнітів з БД */
  startBattle() {
    this.tick = 0;
    this.casters = [];
    this.buffs = [];
    this.temporary = []; // двійники (Клон) з часом життя
    this.visuals = [];
    this.projectiles = [];
    this.chains = [];
    this.active = false;
    const rules = this.rules;
    const om = this.objectManager;
    if (!rules || !om) return;

    const playerTeam = om.isCreator === true ? 1 : 2;
    const sides = [
      { team: playerTeam, progress: om.playerProgress, isPlayer: true },
      { team: playerTeam === 1 ? 2 : 1, progress: om.enemyProgress, isPlayer: false },
    ].sort((a, b) => a.team - b.team);

    const heroRules = rules.heroRules || {};
    const firstCast = Math.round((heroRules.firstCastSeconds ?? 2) * TICKS_PER_SECOND);
    const interval = Math.round((heroRules.castIntervalSeconds ?? 4) * TICKS_PER_SECOND);

    for (const side of sides) {
      const stats = rules.heroStats(side.progress?.hero);
      if (!stats) continue;
      const spells = side.progress
        .activeSpells()
        .filter((id) => rules.spells[id] && rules.canLearn(stats, rules.spells[id]));
      this.casters.push({
        team: side.team,
        isPlayer: side.isPlayer,
        stats,
        mana: stats.mana,
        maxMana: stats.mana,
        spells,
        castCounts: {}, // скільки разів кастував кожне закляття за бій
        nextCastTick: firstCast,
        interval,
        summonType: null, // одна стихія елементалів за бій
        activeClone: null,
      });
    }
    // Тікає весь бій: чари героїв і тимчасові ефекти перків істот (прокляття, скам'яніння...)
    this.active = true;
    this.casters.forEach((caster) => this.loadHeroSprite(caster));
  }

  /** Спрайт героя на коні (тільки візуал): вантажиться у фоні, до того видно лише HUD */
  async loadHeroSprite(caster) {
    const { spriteLoader, configLoader } = this.gameManager;
    if (!caster.stats.heroClass || !spriteLoader) return;
    const key = `hero_${caster.stats.heroClass}`;
    await spriteLoader.loadSprites(key);
    const config = configLoader.getConfig(key);
    if (!config || !this.casters.includes(caster)) return;
    const animator = new Animator(config);
    animator.setSpritesheet(Object.keys(config)[0]);
    animator.setAnimation("idle");
    caster.animator = animator;
  }

  stopBattle() {
    this.active = false;
  }

  /** Один анімаційний тік бою */
  update() {
    if (!this.active) return;
    this.tick++;
    for (const caster of this.casters) caster.animator?.nextFrame();

    // Завершуємо чари, у яких скінчився час
    const expired = this.buffs.filter((b) => b.endTick <= this.tick);
    if (expired.length) {
      this.buffs = this.buffs.filter((b) => b.endTick > this.tick);
      const touched = new Set();
      for (const b of expired) b.units.forEach((u) => touched.add(u));
      [...touched].sort((a, b) => a.id - b.id).forEach((u) => this.recalculateUnit(u));
    }

    // Двійники зникають, коли минає час чар
    for (const t of this.temporary) {
      if (t.endTick > this.tick || t.unit.isDead) continue;
      this.vanish(t.unit);
    }
    this.temporary = this.temporary.filter((t) => t.endTick > this.tick && !t.unit.isDead);

    this.updateUnitCasters();

    for (const caster of this.casters) {
      if (this.tick < caster.nextCastTick || caster.spells.length === 0) continue;
      // Нема цілі для жодного закляття - герой пробує знову за 1 с, а не чекає весь раунд
      caster.nextCastTick = this.tick + Math.min(caster.interval, TICKS_PER_SECOND);
      const spellId = this.castBest(caster, caster.spells);
      if (!spellId) continue;
      const cost = this.rules.spellCost(caster.stats, this.rules.spells[spellId]);
      caster.nextCastTick = this.tick + caster.interval;
      caster.mana -= cost;
      this.perks?.onManaSpent(caster, cost);
      caster.animator?.setAnimation("cast", false);
    }
  }

  advisorFor(team) {
    return new SpellAdvisor(this, team);
  }

  /**
   * Кастує найкорисніше закляття зі списку і повертає його id (null - нема що кастувати).
   * Мана ділиться на касти, які герой ще встигне зробити: поки закляття вкладається в цю частку,
   * рахується лише користь, а дорожче мусить бути настільки ж кориснішим. Кожен повтор закляття
   * за бій важить менше (1/2, 1/3...), щоб черга дійшла й до решти вивчених.
   */
  castBest(caster, spellIds) {
    const advisor = this.advisorFor(caster.team);
    const free = caster.mana === undefined; // істоти-чаклуни мани не витрачають
    const castsLeft = Math.max(1, (advisor.timeLeft * TICKS_PER_SECOND) / (caster.interval || TICKS_PER_SECOND));
    const share = free ? 1 : caster.mana / castsLeft;
    const casts = (caster.unit || caster).castCounts;
    const options = [];
    for (const spellId of spellIds) {
      const spell = this.rules.spells[spellId];
      if (!spell) continue;
      const cost = free ? 0 : this.rules.spellCost(caster.stats, spell);
      if (!free && cost > caster.mana) continue;
      const tier = this.rules.spellTier(caster.stats, spell);
      const best = advisor.best(caster, spellId, spell, tier);
      if (best) options.push({ spellId, spell, targets: best.targets, score: best.worth / Math.max(cost, share, 1) / (1 + (casts[spellId] || 0)) });
    }
    // sort стабільний: за однакової користі - раніше вивчене
    options.sort((a, b) => b.score - a.score);
    const done = options.find((o) => this.cast(caster, o.spellId, o.spell, o.targets));
    if (!done) return null;
    casts[done.spellId] = (casts[done.spellId] || 0) + 1;
    return done.spellId;
  }

  /**
   * Істоти-чаклуни (Огр-маг, Майстер-джин, Чарівник, Феєричний дракон): перк caster
   * {spells, mastery, power, casts, firstSeconds}. Каст від імені юніта без мани героя,
   * найкорисніше зі списку (замість випадкового вибору Heroes 3), раз на раунд, обмежено разів за бій.
   */
  updateUnitCasters() {
    const perks = this.perks;
    if (!perks) return;
    for (const u of this.aliveUnits()) {
      const p = u.perks?.find((x) => x.type === "caster");
      if (!p || !u.canAct) continue;
      if (u._castsLeft === undefined) {
        u._castsLeft = p.casts ?? 3;
        u.castCounts = {};
        u._nextCast = Math.round((p.firstSeconds ?? 2) * TICKS_PER_SECOND);
      }
      if (u._castsLeft <= 0 || this.tick < u._nextCast) continue;
      if (this.castBest(this.unitCaster(u, p), p.spells || [])) {
        u._castsLeft--;
        u._nextCast = this.tick + perks.roundTicks();
      } else {
        u._nextCast = this.tick + TICKS_PER_SECOND;
      }
    }
  }

  /** "Герой" для закляття істоти: сила й майстерність шкіл з перку */
  unitCaster(u, p) {
    const m = p.mastery ?? 1;
    return {
      team: u.team,
      unit: u,
      stats: {
        name: u.displayName || u.unitType,
        power: p.power ?? 3,
        level: 1,
        skills: { air_magic: m, earth_magic: m, fire_magic: m, water_magic: m },
      },
      activeClone: null,
      summonType: "-",
    };
  }

  // ---------- Цілі ----------

  aliveUnits() {
    const om = this.objectManager;
    return [...om.objects, ...om.enemyObjects]
      .filter((u) => !u.isDead && u.health > 0)
      .sort((a, b) => a.id - b.id);
  }

  allies(team) {
    return this.aliveUnits().filter((u) => u.team === team);
  }

  enemies(team) {
    return this.aliveUnits().filter((u) => u.team !== team);
  }

  static center(u) {
    return {
      col: u.gridCol + (u.gridWidth || 1) / 2,
      row: u.gridRow + (u.gridHeight || 1) / 2,
    };
  }

  static distSq(a, b) {
    const ca = SpellManager.center(a);
    const cb = SpellManager.center(b);
    const dc = ca.col - cb.col;
    const dr = ca.row - cb.row;
    return dc * dc + dr * dr;
  }

  /** Чи дістає площа радіусом radius клітинок навколо центру юніта center до тіла юніта u */
  static touches(center, u, radius) {
    const c = SpellManager.center(center);
    const b = SpellManager.center(u);
    const dc = Math.max(0, Math.abs(c.col - b.col) - (u.gridWidth || 1) / 2);
    const dr = Math.max(0, Math.abs(c.row - b.row) - (u.gridHeight || 1) / 2);
    return dc * dc + dr * dr <= radius * radius;
  }

  /** "Сила" юніта: здоров'я і шкода */
  static threat(u) {
    const dmg = u.isRanged ? u.bulletConfig?.bulletDamage || u.attackDamage || 0 : u.attackDamage || 0;
    return (u.maxHealth || 0) + dmg * 10;
  }

  buffCount(unit, spellId) {
    return this.buffs.filter((b) => b.spellId === spellId && b.units.includes(unit)).length;
  }

  hasBuff(unit, spellId) {
    return this.buffs.some((b) => b.spellId === spellId && b.units.includes(unit));
  }

  get perks() {
    return this.gameManager.perkSystem || this.objectManager?.perks || null;
  }

  /** Чи може юніт отримати закляття: Жага крові - ближній бій, Влучність - стрільці, імунітети істот */
  canReceive(spell, spellId, u) {
    if (spell.meleeOnly && u.isRanged) return false;
    if (spell.rangedOnly && !u.isRanged) return false;
    return !this.perks || this.perks.spellAffects(spellId, spell, u);
  }

  /** Полеглі союзники, яких може повернути Воскресіння (живі істоти) або Підняття мертвих (нежить) */
  raisableAllies(team, spell) {
    const perks = this.perks;
    if (!perks) return [];
    const tag = (u, name) => perks.constructor.hasTag(u, name);
    const delay = perks.secondsToTicks(1);
    return this.objectManagerUnits().filter(
      (d) =>
        d.team === team &&
        d.isDead &&
        !d._consumed &&
        !d.isSummoned &&
        d._reviveAt === undefined &&
        d._deathTick !== undefined &&
        perks.tick - d._deathTick >= delay &&
        (spell.undeadOnly ? tag(d, "undead") : !tag(d, "undead") && !tag(d, "elemental") && !tag(d, "unliving"))
    );
  }

  /** Характеристики істоти, яку закличе герой команди team */
  summonConfig(unitType, team) {
    const om = this.objectManager;
    const base = om.baseConfigFor(unitType);
    return base && om.resolveUnitConfig(unitType, base, team === (om.isCreator === true ? 1 : 2));
  }

  objectManagerUnits() {
    const om = this.objectManager;
    return [...om.objects, ...om.enemyObjects].sort((a, b) => a.id - b.id);
  }

  /** Ранг юніта 1-4 (tier_one...tier_four) */
  static tierNumber(u) {
    const t = u.unitInfo?.unitTier || "";
    return { tier_one: 1, tier_two: 2, tier_three: 3, tier_four: 4 }[t] || 1;
  }

  /** Знімає з юніта всі чари і стани (Розвіювання) */
  removeAllBuffs(unit) {
    let changed = false;
    for (const b of this.buffs) {
      if (b.units.includes(unit) && b.endTick !== Infinity) {
        b.units = b.units.filter((u) => u !== unit);
        changed = true;
      }
    }
    if (changed) {
      this.buffs = this.buffs.filter((b) => b.units.length > 0);
      this.recalculateUnit(unit);
    }
  }

  /** Знімає з юніта чари, у яких є ключ стану (сліпота від удару, берсерк після атаки) */
  removeByStat(unit, key) {
    if (!this.buffs.some((b) => b.stats?.[key] && b.units.includes(unit))) return;
    for (const b of this.buffs) {
      if (b.stats?.[key]) b.units = b.units.filter((u) => u !== unit);
    }
    this.buffs = this.buffs.filter((b) => b.units.length > 0);
    this.recalculateUnit(unit);
  }

  breakOnHit(unit) {
    this.removeByStat(unit, "blind");
  }

  endBerserk(unit) {
    this.removeByStat(unit, "berserk");
  }

  /** Двійник або тимчасовий юніт зникає без тіла */
  vanish(unit) {
    unit.isDead = true;
    unit.canAct = false;
    unit.health = 0;
    unit.hidden = true;
    unit._consumed = true;
    unit.isAttacking = false;
    unit.attackTarget = null;
    unit.isMoving = false;
  }

  /**
   * Магічне дзеркало: перше вороже закляття на одного юніта відбивається в армію заклинача
   * (на найсильнішого, кого закляття зачіпає). Повертає нову ціль або ту саму.
   */
  reflect(caster, spellId, spell, target) {
    if (!target || target.team === caster.team) return target;
    const b = this.buffs.find((x) => x.stats?.mirror && x.units.includes(target) && (x.charges ?? 1) > 0);
    if (!b) {
      // Природне дзеркало (Феєричний дракон): кожне N-те вороже закляття
      const nat = target.perks?.find((x) => x.type === "naturalMirror");
      if (!nat) return target;
      target._mirrorCount = (target._mirrorCount || 0) + 1;
      if (target._mirrorCount % (nat.every || 5) !== 0) return target;
      return this.reflected(caster, spellId, spell) || target;
    }
    b.charges = (b.charges ?? 1) - 1;
    if (b.charges <= 0) {
      b.units = b.units.filter((u) => u !== target);
      this.buffs = this.buffs.filter((x) => x.units.length > 0);
      this.recalculateUnit(target);
    }
    return this.reflected(caster, spellId, spell) || target;
  }

  /** На кого падає відбите закляття: найсильніший в армії заклинача, кого воно зачіпає */
  reflected(caster, spellId, spell) {
    const pool = this.allies(caster.team).filter((u) => this.canReceive(spell, spellId, u));
    return pickBest(pool, SpellManager.threat);
  }

  /** Чи висить на юніті ворожа чара (від героя іншої команди) */
  hostileOn(unit, team) {
    return this.buffs.some((b) => b.team !== team && b.units.includes(unit));
  }

  // ---------- Каст ----------

  /** Застосовує закляття до цілей, які вибрав SpellAdvisor. false - не вийшло (нема місця) */
  cast(caster, spellId, spell, targets) {
    const tier = this.rules.spellTier(caster.stats, spell);
    const value = this.rules.spellValue(spell, caster.stats, spellId);
    // Магічне дзеркало ворога: одиночне шкідливе закляття летить назад
    if (byTier(spell.target, tier) === "enemy") {
      targets = [this.reflect(caster, spellId, spell, targets[0])];
    }
    let shown = targets;

    if (spell.type === "dispel") {
      targets.forEach((t) => {
        this.removeAllBuffs(t);
        this.effect(t, spell.effect, spell.effectFallback);
      });
    } else if (spell.type === "resurrect") {
      const t = targets[0];
      if (!this.perks?.revive(t, 100, value)) return false;
      this.effect(t, spell.effect, spell.effectFallback);
    } else if (spell.type === "clone") {
      const src = targets[0];
      const om = this.objectManager;
      const cell = this.perks?.freeCellNear(src, src.gridCol, src.gridRow);
      const clone = cell && om.spawnBattleUnit?.(src.unitType, caster.team, cell.col, cell.row);
      if (!clone) return false;
      clone.isClone = true;
      clone.health = src.health;
      caster.activeClone = clone;
      const seconds = this.rules.spellDuration(caster.stats, spell);
      this.temporary.push({ unit: clone, endTick: this.tick + Math.round(seconds * TICKS_PER_SECOND) });
      this.effect(clone, spell.effect, spell.effectFallback);
      shown = [clone];
    } else if (spell.type === "summon") {
      const om = this.objectManager;
      const front = targets[0];
      const summoned = [];
      for (let i = 0; i < value; i++) {
        const probe = { gridWidth: 2, gridHeight: 2, ...(om.baseConfigFor?.(spell.unit) || {}) };
        const cell = this.perks?.freeCellNear(probe, front.gridCol, front.gridRow);
        const unit = cell && om.spawnBattleUnit?.(spell.unit, caster.team, cell.col, cell.row);
        if (!unit) break;
        unit.attackCooldown = 0;
        summoned.push(unit);
        this.effect(unit, spell.effect, spell.effectFallback);
      }
      if (summoned.length === 0) return false;
      caster.summonType = spell.unit;
      shown = summoned;
    } else if (spell.type === "damage") {
      if (spell.jumps) shown = this.castChain(caster, spell, targets[0], value, tier, spellId);
      else targets.forEach((t) => this.damage(caster, spell, t, value, spellId));
      if (spell.friendlyFire) shown = [];
    } else if (spell.type === "heal") {
      for (const t of targets) {
        if (spell.dispel) this.dispel(t, caster.team);
        t.health = Math.min(t.maxHealth, t.health + value);
        this.effect(t, spell.effect);
      }
    } else if (spell.type === "buff" || spell.type === "debuff") {
      const units = targets;
      // Антимагія спершу знімає ворожі чари
      if (spell.dispelHostile) units.forEach((u) => this.dispel(u, caster.team));
      const seconds = this.rules.spellDuration(caster.stats, spell);
      const stats = byTier(spell.stats, tier) || {};
      this.buffs.push({
        team: caster.team,
        spellId,
        hostile: spell.type === "debuff",
        stats,
        units,
        charges: stats.mirror,
        endTick: spell.permanent ? Infinity : this.tick + Math.round(seconds * TICKS_PER_SECOND),
      });
      units.forEach((u) => {
        this.recalculateUnit(u);
        this.effect(u, spell.effect, spell.effectFallback);
      });
      shown = units;
    } else {
      return false;
    }

    this.addVisual(caster, spell, shown);
    return true;
  }

  /** Шлях ланцюгової блискавки: ціль і частка шкоди, щоразу найближчий ще не вражений ворог */
  chainPath(first, spell, tier) {
    const path = [{ target: first, share: 1 }];
    const rest = this.allies(first.team).filter((u) => u !== first);
    const jumps = byTier(spell.jumps, tier);
    while (path.length <= jumps && rest.length) {
      const last = path[path.length - 1];
      const next = pickBest(rest, (u) => -SpellManager.distSq(u, last.target));
      rest.splice(rest.indexOf(next), 1);
      path.push({ target: next, share: last.share * spell.falloff });
    }
    return path;
  }

  castChain(caster, spell, first, value, tier, spellId) {
    const path = this.chainPath(first, spell, tier);
    for (const { target, share } of path) this.damage(caster, spell, target, Math.round(value * share), spellId);
    return path.map((p) => p.target);
  }

  /**
   * Скільки шкоди закляття завдасть юніту. Опір героя цілі зменшує шкоду, захист юніта не діє.
   * Перки цілі: імунітет, опір магії, вразливість, аура опору союзного єдинорога.
   */
  spellDamageOn(spellId, spell, target, value) {
    const factor = this.perks ? this.perks.spellDamageFactor(spellId, spell, target, this.allies(target.team)) : 1;
    return value * (target.spellDamageTaken ?? 1) * factor;
  }

  damage(caster, spell, target, value, spellId = null) {
    const attackAction = this.gameManager.actionManager?.actions?.attack;
    const amount = this.spellDamageOn(spellId, spell, target, value);
    if (amount <= 0) return;
    const fakeAttacker = {
      id: `spell_${caster.team}`,
      name: spell.name,
      team: caster.team,
      attackDamage: amount,
      isSpell: true,
    };
    if (attackAction) {
      attackAction.dealDamage(fakeAttacker, target, 1);
    } else {
      target.health -= amount;
      if (target.health <= 0) target.isDead = true;
    }
    // Снаряд малює влучання сам, коли долітає
    if (spell.visual?.kind !== "projectile") this.effect(target, spell.effect, spell.effectFallback);
  }

  /** Зцілення знімає з юніта ворожі чари */
  dispel(unit, team) {
    let changed = false;
    for (const b of this.buffs) {
      if (b.team !== team && b.units.includes(unit)) {
        b.units = b.units.filter((u) => u !== unit);
        changed = true;
      }
    }
    if (changed) {
      this.buffs = this.buffs.filter((b) => b.units.length > 0);
      this.recalculateUnit(unit);
    }
  }

  /** Знімає з юніта корисні чари його ж героя (зміїна муха, бабка) */
  dispelBeneficial(unit) {
    let changed = false;
    for (const b of this.buffs) {
      if (b.team === unit.team && !b.hostile && b.units.includes(unit)) {
        b.units = b.units.filter((u) => u !== unit);
        changed = true;
      }
    }
    if (changed) {
      this.buffs = this.buffs.filter((b) => b.units.length > 0);
      this.recalculateUnit(unit);
    }
  }

  effect(unit, effectName, fallback = null) {
    const em = this.objectManager.effectManager;
    if (!effectName || !em) return;
    // Спрайту нового закляття ще немає - показуємо схожий
    if (fallback && !this.gameManager.configLoader?.getConfig?.(effectName)) effectName = fallback;
    try {
      em.createEffectOnUnit(unit, effectName, { loop: false, autoRemove: true });
    } catch (e) {
      // ефект тільки візуальний
    }
  }

  /** Перераховує характеристики юніта від базових значень з урахуванням активних чар */
  recalculateUnit(unit) {
    if (!unit._spellBase) {
      unit._spellBase = {
        attackSpeed: unit.attackSpeed,
        moveSpeed: unit.moveSpeed,
        attackDamage: unit.attackDamage,
        bulletDamage: unit.bulletConfig?.bulletDamage,
        damageTaken: unit.damageTaken ?? 1,
        meleeDamageTaken: unit.meleeDamageTaken ?? 1,
        rangedDamageTaken: unit.rangedDamageTaken ?? 1,
      };
    }
    const mult = {};
    for (const b of this.buffs) {
      if (!b.units.includes(unit)) continue;
      for (const [k, v] of Object.entries(b.stats)) {
        if (SPECIAL_STATS.has(k)) continue; // додається або вмикає стан, а не множиться
        mult[k] = (mult[k] || 1) * v;
      }
    }
    for (const key of SCALED_STATS) {
      const base = unit._spellBase[key];
      if (base === undefined || base === null) continue;
      const value = mult[key] ? scaleStat(key, base, mult[key]) : base;
      if (key === "bulletDamage") {
        if (unit.bulletConfig) unit.bulletConfig.bulletDamage = value;
      } else {
        unit[key] = value;
      }
    }
    for (const key of TAKEN_STATS) {
      const base = unit._spellBase[key] ?? 1;
      unit[key] = mult[key] ? Math.round(base * mult[key] * 1000) / 1000 : base;
    }
    // Ефекти перків: захист (кислотний подих - додається), максимум здоров'я (старіння), оглушення
    let defenseAdd = 0;
    let stunned = false;
    const st = { fireShield: 0, frenzy: 0, slayer: 0, antiMagic: 0, berserk: false, noShoot: false };
    for (const b of this.buffs) {
      if (!b.units.includes(unit)) continue;
      const s = b.stats || {};
      if (s.defense) defenseAdd += s.defense;
      if (b.stun || s.blind) stunned = true;
      for (const k of ["fireShield", "frenzy", "slayer", "antiMagic"]) if (s[k]) st[k] = Math.max(st[k], s[k]);
      if (s.berserk) st.berserk = true;
      if (s.noShoot) st.noShoot = true;
    }
    if (unit._spellBase.defense === undefined) unit._spellBase.defense = unit.defense ?? 0;
    if (unit._spellBase.maxHealth === undefined) unit._spellBase.maxHealth = unit.maxHealth;
    if (unit._spellBase.attack === undefined) unit._spellBase.attack = unit.attack ?? 0;
    if (unit._spellBase.isRanged === undefined) unit._spellBase.isRanged = !!unit.isRanged;
    unit.defense = Math.max(0, unit._spellBase.defense + defenseAdd);
    // Шаленство: атака + % захисту, захист - нуль
    unit.attack = unit._spellBase.attack + (st.frenzy ? unit.defense * st.frenzy : 0);
    if (st.frenzy) unit.defense = 0;
    unit.fireShieldPercent = st.fireShield;
    unit.slayerLevel = st.slayer;
    unit.antiMagicLevel = st.antiMagic;
    unit.berserk = st.berserk;
    // Забудькуватість: стрілець б'ється врукопаш
    unit.isRanged = unit._spellBase.isRanged && !st.noShoot;
    unit.maxHealth = Math.round(unit._spellBase.maxHealth * (mult.maxHealth || 1) * 1000) / 1000;
    if (unit.health > unit.maxHealth) unit.health = unit.maxHealth;
    if (!unit.isDead) unit.canAct = !stunned;
    if (stunned) {
      unit.isMoving = false;
      unit.moveTarget = null;
    }
  }

  // ---------- Візуал (не впливає на бій) ----------

  /** Ноги героя: верхній кут поля, на межі неба й землі (як у Heroes 3) */
  heroAnchor(team) {
    const canvas = this.gameManager.canvas || this.objectManager.ctx?.canvas;
    const width = canvas?.width || 1200;
    const grid = this.gameManager.gridManager;
    const y = grid ? grid.skyRows * grid.cellHeight : 160;
    return team === 1 ? { x: 60, y } : { x: width - 60, y };
  }

  addVisual(caster, spell, targets) {
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    this.visuals.push({
      start: now,
      duration: 900,
      team: caster.team,
      color: spell.visual?.color || (spell.type === "heal" ? "#7dff9a" : "#ffd24a"),
      text: `${caster.stats.name}: ${spell.name}`,
    });
    const anchor = caster.unit ? { x: caster.unit.x, y: caster.unit.y + HERO_HAND_HEIGHT / 2 } : this.heroAnchor(caster.team);
    if (spell.visual?.kind === "chain") {
      this.chains.push({
        start: now,
        from: { x: anchor.x, y: anchor.y - HERO_HAND_HEIGHT },
        targets,
        effect: spell.effect,
      });
      return;
    }
    if (spell.visual?.kind !== "projectile") return;
    for (const target of targets) {
      this.projectiles.push({
        start: now,
        from: { x: anchor.x, y: anchor.y - HERO_HAND_HEIGHT },
        target,
        effect: spell.effect,
      });
    }
  }

  /** Точка влучання - середина тіла юніта (як offsetY "center" у ефектів) */
  static bodyCenter(unit) {
    const f = unit.animator?.activeFrame;
    return { x: unit.x, y: unit.y - (f ? f.height / 2 : 0) };
  }

  /** Розряд-спрайт від руки героя до першої цілі і далі від цілі до цілі */
  renderChains(ctx, now) {
    this.chains = this.chains.filter((c) => now - c.start < CHAIN_MS);
    for (const c of this.chains) {
      const sheet = Object.values(this.objectManager.configLoader.getConfig(c.effect) || {})[0];
      const image = sheet?.sourceImage?.link;
      const f = sheet?.animations?.bolt?.frames?.[0];
      if (!image || !f) continue;
      const elapsed = now - c.start;
      const mirror = Math.floor(elapsed / CHAIN_FLICKER_MS) % 2 === 1;
      ctx.save();
      ctx.globalAlpha = Math.min(1, 2 * (1 - elapsed / CHAIN_MS));
      let a = c.from;
      for (const target of c.targets) {
        const b = SpellManager.bodyCenter(target);
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        ctx.save();
        ctx.translate(a.x, a.y);
        // спрайт розряду вертикальний (зверху вниз) - повертаємо вздовж відрізка
        ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x) - Math.PI / 2);
        if (mirror) ctx.scale(-1, 1);
        ctx.drawImage(image, f.x, f.y, f.width, f.height, -f.width / 2, 0, f.width, len);
        ctx.restore();
        a = b;
      }
      ctx.restore();
    }
  }

  /** Снаряди летять від руки героя; долетівши, запускають ефект влучання на цілі */
  renderProjectiles(ctx, now) {
    this.projectiles = this.projectiles.filter((p) => {
      const to = SpellManager.bodyCenter(p.target);
      const dx = to.x - p.from.x;
      const dy = to.y - p.from.y;
      const dist = Math.hypot(dx, dy);
      const elapsed = now - p.start;
      const t = dist > 0 ? (elapsed * PROJECTILE_SPEED) / dist : 1;
      if (t >= 1) {
        this.effect(p.target, p.effect);
        return false;
      }
      const sheet = Object.values(this.objectManager.configLoader.getConfig(p.effect) || {})[0];
      const image = sheet?.sourceImage?.link;
      if (!image) return true;
      // fly0 - горизонтально, fly4 - вертикально вниз; вліво - дзеркально
      const angle = Math.atan2(Math.max(0, dy), Math.abs(dx));
      const dir = Math.min(4, Math.round((angle / (Math.PI / 2)) * 4));
      const frames = sheet.animations[`fly${dir}`]?.frames;
      if (!frames?.length) return true;
      const f = frames[Math.floor(elapsed / PROJECTILE_FRAME_MS) % frames.length];
      ctx.save();
      ctx.translate(p.from.x + dx * t, p.from.y + dy * t);
      if (dx < 0) ctx.scale(-1, 1);
      ctx.drawImage(
        image,
        f.x, f.y, f.width, f.height,
        f.x - f.frameCenter.x, f.y - f.frameCenter.y, f.width, f.height
      );
      ctx.restore();
      return true;
    });
  }

  render(ctx) {
    if (!this.casters.length) return;
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    this.visuals = this.visuals.filter((v) => now - v.start < v.duration);

    // Герої на конях: лівий дивиться праворуч, правий - дзеркально
    for (const c of this.casters) {
      const f = c.animator?.activeFrame;
      if (!f) continue;
      const a = this.heroAnchor(c.team);
      c.renderer ||= new Renderer(ctx, c.animator);
      c.renderer.draw(a.x - (f.frameCenter.x - f.x), a.y - (f.frameCenter.y - f.y), {
        dx: c.team === 1 ? 1 : -1,
      });
    }

    this.renderProjectiles(ctx, now);
    this.renderChains(ctx, now);

    // Назва закляття під героєм
    ctx.save();
    for (const v of this.visuals) {
      const t = (now - v.start) / v.duration;
      ctx.globalAlpha = Math.max(0, 1 - t);
      ctx.fillStyle = v.color;
      const anchor = this.heroAnchor(v.team);
      ctx.font = "bold 14px Arial";
      ctx.textAlign = v.team === 1 ? "left" : "right";
      ctx.fillText(v.text, anchor.x + (v.team === 1 ? -40 : 40), anchor.y + 18 + 18 * t);
    }
    ctx.restore();

    // HUD героїв над головою: ім'я і мана
    ctx.save();
    for (const c of this.casters) {
      const a = this.heroAnchor(c.team);
      const w = 120;
      const x = c.team === 1 ? a.x - 40 : a.x + 40 - w;
      const y = 4;
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = "#1b1410";
      ctx.fillRect(x, y, w, 34);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "#c9a14a";
      ctx.strokeRect(x, y, w, 34);
      ctx.fillStyle = "#f3e2b3";
      ctx.font = "bold 12px Arial";
      ctx.textAlign = "left";
      ctx.fillText(`${c.stats.name} (${c.stats.level})`, x + 6, y + 14);
      ctx.fillStyle = "#2a2a4a";
      ctx.fillRect(x + 6, y + 20, w - 12, 8);
      ctx.fillStyle = "#4f8cff";
      const ratio = c.maxMana > 0 ? c.mana / c.maxMana : 0;
      ctx.fillRect(x + 6, y + 20, (w - 12) * ratio, 8);
    }
    ctx.restore();
  }
}
