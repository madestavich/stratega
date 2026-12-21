/**
 * SpellManager - магія героїв у бою.
 *
 * Герой кожного гравця сам кастує вивчені закляття (автокаст), по черзі,
 * поки вистачає мани. Усе, що впливає на бій, рахується детерміновано:
 *  - update() викликається тільки на анімаційних тіках (12 разів на секунду)
 *    з ігрового циклу, тому каст відбувається на тому самому тіку в обох гравців;
 *  - герої обробляються у фіксованому порядку (команда 1, потім команда 2);
 *  - цілі обираються з живих юнітів, відсортованих за id, за клітинками сітки;
 *  - шкода йде через AttackAction.dealDamage, як у звичайних атаках.
 * Візуальні ефекти (блискавки, написи, HUD) тільки малюються і на бій не впливають.
 */

import { scaleStat } from "./progression.js";
import { Animator, Renderer } from "../import.js";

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

function byTier(value, tier) {
  return Array.isArray(value) ? value[Math.min(tier, value.length - 1)] : value;
}

export class SpellManager {
  constructor(gameManager) {
    this.gameManager = gameManager;
    this.casters = [];
    this.buffs = [];
    this.visuals = [];
    this.projectiles = [];
    this.chains = [];
    this.tick = 0;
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
        nextSpell: 0,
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
      for (let i = 0; i < caster.spells.length; i++) {
        const index = (caster.nextSpell + i) % caster.spells.length;
        const spellId = caster.spells[index];
        const spell = this.rules.spells[spellId];
        if (!spell) continue;
        const cost = this.rules.spellCost(caster.stats, spell);
        if (cost > caster.mana) continue;
        if (this.cast(caster, spellId, spell)) {
          caster.nextCastTick = this.tick + caster.interval;
          caster.mana -= cost;
          this.perks?.onManaSpent(caster, cost);
          caster.animator?.setAnimation("cast", false);
          caster.nextSpell = (index + 1) % caster.spells.length;
          break;
        }
      }
    }
  }

  /**
   * Істоти-чаклуни (Огр-маг, Майстер-джин, Чарівник, Феєричний дракон): перк caster
   * {spells, mastery, power, casts, firstRounds}. Каст від імені юніта без мани героя,
   * по черзі зі списку (замість випадкового вибору Heroes 3), раз на раунд, обмежено разів за бій.
   */
  updateUnitCasters() {
    const perks = this.perks;
    if (!perks) return;
    for (const u of this.aliveUnits()) {
      const p = u.perks?.find((x) => x.type === "caster");
      if (!p || !u.canAct) continue;
      if (u._castsLeft === undefined) {
        u._castsLeft = p.casts ?? 3;
        u._castIndex = 0;
        u._nextCast = Math.round((p.firstSeconds ?? 2) * TICKS_PER_SECOND);
      }
      if (u._castsLeft <= 0 || this.tick < u._nextCast) continue;
      const caster = this.unitCaster(u, p);
      const list = p.spells || [];
      let done = false;
      for (let i = 0; i < list.length && !done; i++) {
        const index = (u._castIndex + i) % list.length;
        const spellId = list[index];
        const spell = this.rules.spells[spellId];
        if (spell && this.cast(caster, spellId, spell)) {
          done = true;
          u._castIndex = (index + 1) % list.length;
        }
      }
      if (done) {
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

  static pickBy(units, score) {
    // Найбільший score, при рівності - менший id (units уже відсортовані)
    let best = null;
    let bestScore = -Infinity;
    for (const u of units) {
      const sc = score(u);
      if (sc > bestScore) {
        best = u;
        bestScore = sc;
      }
    }
    return best;
  }

  /** "Сила" юніта для вибору цілі: здоров'я і шкода */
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

  /** Хто може отримати цю чару (Жага крові - тільки ближній бій, Влучність - тільки стрільці) */
  eligible(spell, units, spellId = null) {
    let list = units;
    if (spell.meleeOnly) list = list.filter((u) => !u.isRanged);
    if (spell.rangedOnly) list = list.filter((u) => u.isRanged);
    // Імунітет істоти до закляття (дракони, елементалі...)
    const perks = this.perks;
    if (perks && spellId) list = list.filter((u) => perks.spellAffects(spellId, spell, u));
    return list;
  }

  findTargets(caster, spellId, spell, tier) {
    const team = caster.team;
    const target = byTier(spell.target, tier);
    switch (target) {
      case "weakestEnemy": {
        const t = SpellManager.pickBy(this.enemies(team), (u) => -u.health);
        return t ? [t] : [];
      }
      case "strongestEnemy": {
        const t = SpellManager.pickBy(this.enemies(team), (u) => u.health);
        return t ? [t] : [];
      }
      case "densestEnemyArea": {
        const enemies = this.enemies(team);
        const r2 = (spell.radius ?? 4) ** 2;
        const center = SpellManager.pickBy(
          enemies,
          (c) => enemies.filter((u) => SpellManager.distSq(u, c) <= r2).length
        );
        if (!center) return [];
        let hit = enemies.filter((u) => SpellManager.distSq(u, center) <= r2);
        if (spell.excludeCenter) hit = hit.filter((u) => u !== center);
        return hit.length >= (spell.minTargets ?? 1) ? hit : [];
      }
      case "ally": {
        const pool = this.eligible(spell, this.allies(team), spellId).filter((u) => !this.hasBuff(u, spellId));
        const t = SpellManager.pickBy(pool, SpellManager.threat);
        return t ? [t] : [];
      }
      case "allAllies": {
        // Та сама чара на всіх не накладається вдруге, поки діє
        if (this.buffs.some((b) => b.team === team && b.spellId === spellId)) return [];
        return this.eligible(spell, this.allies(team), spellId);
      }
      case "enemy": {
        let pool = this.eligible(spell, this.enemies(team), spellId);
        if (!spell.stacks) pool = pool.filter((u) => !this.hasBuff(u, spellId));
        else pool = pool.filter((u) => this.buffCount(u, spellId) < (spell.maxStacks ?? 3));
        const t = SpellManager.pickBy(pool, SpellManager.threat);
        return t ? [t] : [];
      }
      case "allEnemies": {
        if (this.buffs.some((b) => b.team === team && b.spellId === spellId)) return [];
        return this.eligible(spell, this.enemies(team), spellId);
      }
      case "woundedAlly": {
        const pool = this.allies(team).filter(
          (u) => u.health < u.maxHealth * 0.75 || this.hostileOn(u, team)
        );
        const t = SpellManager.pickBy(pool, (u) => (u.maxHealth - u.health) / (u.maxHealth || 1));
        return t ? [t] : [];
      }
      case "allWoundedAllies": {
        const allies = this.allies(team);
        const needs = allies.some((u) => u.health < u.maxHealth * 0.75 || this.hostileOn(u, team));
        return needs ? allies : [];
      }
      // старі назви цілей
      case "mostWoundedAllyArea": {
        const allies = this.allies(team);
        const center = SpellManager.pickBy(
          allies.filter((u) => u.health < u.maxHealth * 0.75),
          (u) => -(u.health / u.maxHealth)
        );
        if (!center) return [];
        const r2 = (spell.radius ?? 5) ** 2;
        return allies.filter((u) => u.health < u.maxHealth && SpellManager.distSq(u, center) <= r2);
      }
      // ---- обидві сторони ----
      case "allNonUndead":
        return this.aliveUnits().filter((u) => !this.perks?.constructor.hasTag?.(u, "undead") && this.affects(spellId, spell, u));
      case "allUnits":
        return this.aliveUnits().filter((u) => this.affects(spellId, spell, u));
      // ---- воскресіння, двійник, виклик ----
      case "deadAlly": {
        const perks = this.perks;
        if (!perks) return [];
        const delay = perks.secondsToTicks(1);
        const undead = (u) => perks.constructor.hasTag(u, "undead");
        const pool = this.objectManagerUnits().filter(
          (d) =>
            d.team === team &&
            d.isDead &&
            !d._consumed &&
            !d.isSummoned &&
            d._reviveAt === undefined &&
            d._deathTick !== undefined &&
            perks.tick - d._deathTick >= delay &&
            (spell.undeadOnly ? undead(d) : !undead(d) && !perks.constructor.hasTag(d, "elemental") && !perks.constructor.hasTag(d, "unliving"))
        );
        const t = perks.constructor.strongest(pool);
        return t ? [t] : [];
      }
      case "cloneAlly": {
        if (caster.activeClone && !caster.activeClone.isDead) return [];
        const maxTier = byTier(spell.maxTier, tier) ?? 4;
        const pool = this.allies(team).filter((u) => !u.isSummoned && SpellManager.tierNumber(u) <= maxTier);
        const t = SpellManager.pickBy(pool, SpellManager.threat);
        return t ? [t] : [];
      }
      case "summon": {
        if (caster.summonType && caster.summonType !== spell.unit) return [];
        if (caster.summonType) return []; // раз за бій
        const allies = this.allies(team);
        const enemies = this.enemies(team);
        if (!allies.length || !enemies.length) return [];
        // біля свого юніта, найближчого до ворогів
        const front = SpellManager.pickBy(allies, (u) => -Math.min(...enemies.map((e) => SpellManager.distSq(u, e))));
        return front ? [front] : [];
      }
      // ---- розвіювання ----
      case "dispelAlly": {
        const pool = this.allies(team).filter((u) => this.hostileOn(u, team));
        const t = SpellManager.pickBy(pool, SpellManager.threat);
        return t ? [t] : [];
      }
      case "dispelAny": {
        const pool = [
          ...this.allies(team).filter((u) => this.hostileOn(u, team)),
          ...this.enemies(team).filter((u) => this.beneficialOn(u)),
        ].sort((a, b) => a.id - b.id);
        const t = SpellManager.pickBy(pool, SpellManager.threat);
        return t ? [t] : [];
      }
      case "dispelAll": {
        const units = this.aliveUnits();
        const score = (pred) => units.filter(pred).reduce((sum, u) => sum + SpellManager.threat(u), 0);
        const gain = score((u) => (u.team === team ? this.hostileOn(u, team) : this.beneficialOn(u)));
        const loss = score((u) => (u.team === team ? this.beneficialOn(u) : this.hostileOn(u, u.team)));
        if (gain <= loss) return [];
        return units.filter((u) => this.buffs.some((b) => b.units.includes(u) && b.endTick !== Infinity));
      }
      default:
        return [];
    }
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

  affects(spellId, spell, u) {
    const perks = this.perks;
    return !perks || perks.spellAffects(spellId, spell, u);
  }

  /** Чи висить на юніті корисна чара його власного героя (не до кінця бою) */
  beneficialOn(unit) {
    return this.buffs.some((b) => b.team === unit.team && !b.hostile && b.units.includes(unit) && b.endTick !== Infinity);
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
      const pool = this.eligible(spell, this.allies(caster.team), spellId);
      return SpellManager.pickBy(pool, SpellManager.threat) || target;
    }
    b.charges = (b.charges ?? 1) - 1;
    if (b.charges <= 0) {
      b.units = b.units.filter((u) => u !== target);
      this.buffs = this.buffs.filter((x) => x.units.length > 0);
      this.recalculateUnit(target);
    }
    const pool = this.eligible(spell, this.allies(caster.team), spellId);
    return SpellManager.pickBy(pool, SpellManager.threat) || target;
  }

  /** Закляття по всіх: каст лише коли ворогам болить помітно більше, ніж своїм */
  massWorthIt(caster, spellId, spell, targets, value) {
    let enemyLoss = 0;
    let allyLoss = 0;
    for (const t of targets) {
      const f = this.perks ? this.perks.spellDamageFactor(spellId, spell, t, this.allies(t.team)) : 1;
      const loss = Math.min(t.health, value * (t.spellDamageTaken ?? 1) * f) + (value * f >= t.health ? SpellManager.threat(t) * 0.2 : 0);
      if (t.team === caster.team) allyLoss += loss;
      else enemyLoss += loss;
    }
    return enemyLoss > 0 && enemyLoss >= allyLoss * 1.5;
  }

  /** Чи висить на юніті ворожа чара (від героя іншої команди) */
  hostileOn(unit, team) {
    return this.buffs.some((b) => b.team !== team && b.units.includes(unit));
  }

  // ---------- Каст ----------

  cast(caster, spellId, spell) {
    const tier = this.rules.spellTier(caster.stats, spell);
    let targets = this.findTargets(caster, spellId, spell, tier);
    if (targets.length === 0) return false;
    const value = this.rules.spellValue(spell, caster.stats, spellId);
    // Магічне дзеркало ворога: одиночне шкідливе закляття летить назад
    if (targets.length === 1 && (spell.type === "damage" || spell.type === "debuff")) {
      targets = [this.reflect(caster, spellId, spell, targets[0])];
    }
    if (spell.friendlyFire && !this.massWorthIt(caster, spellId, spell, targets, value)) return false;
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
    } else if (spell.type === "damage" || spell.type === "chain") {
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
      const units = this.eligible(spell, targets, spellId);
      if (units.length === 0) return false;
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

  castChain(caster, spell, first, value, tier, spellId = null) {
    const hit = [first];
    let current = first;
    let amount = value;
    this.damage(caster, spell, current, amount, spellId);
    const jumps = byTier(spell.jumps, tier) ?? 3;
    for (let i = 0; i < jumps; i++) {
      const rest = this.enemies(caster.team).filter((u) => !hit.includes(u));
      const next = SpellManager.pickBy(rest, (u) => -SpellManager.distSq(u, current));
      if (!next) break;
      amount = amount * (spell.falloff ?? 0.5);
      hit.push(next);
      this.damage(caster, spell, next, Math.round(amount), spellId);
      current = next;
    }
    return hit;
  }

  damage(caster, spell, target, value, spellId = null) {
    const attackAction = this.gameManager.actionManager?.actions?.attack;
    // Опір героя цілі зменшує шкоду заклять; захист юніта на закляття не діє.
    // Перки цілі: імунітет, опір магії, вразливість, аура опору союзного єдинорога.
    const perks = this.perks;
    const factor = perks
      ? perks.spellDamageFactor(spellId, spell, target, this.allies(target.team))
      : 1;
    if (factor <= 0) return;
    const amount = value * (target.spellDamageTaken ?? 1) * factor;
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
