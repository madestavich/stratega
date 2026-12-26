/**
 * SpellAdvisor - вибір цілі закляття й оцінка його користі.
 *
 * Уся користь рахується в одній валюті - очках здоров'я: скільки шкоди ворог отримає додатково
 * плюс скільки шкоди не отримають свої. Тому шкоду, чари, лікування й виклик можна порівняти
 * між собою, а ціль завжди та, де користь найбільша:
 *  - шкода важить більше по юнітах, небезпечних на одиницю здоров'я (стрілець, а не селянин),
 *    і не більше за здоров'я цілі; імунітет і опір враховано;
 *  - чари рахуються за час, який юніт справді битиметься (поки йде до ворога, бонус шкоди марний);
 *  - захист рахується за шкодою, яку юніт отримує від тих, хто його зараз б'є.
 *
 * Детермінізм: лише стан бою, юніти за id, арифметика і Math.sqrt (точні в усіх браузерах).
 */

import { attackDefenseMultiplier } from "../game_objects/combat.js";
import { PerkSystem } from "./perks.js";

// Кадри атаки програються 24 рази на секунду (див. battleSimulation.js)
const ATTACK_FRAMES_PER_SECOND = 24;
// Пікселів за секунду на одиницю moveSpeed (див. moveAction.js)
const PIXELS_PER_SPEED = 10;
// Чи варто витрачати ману на лікування: менше за цю частку здоров'я
const WOUNDED_SHARE = 0.75;

export function byTier(value, tier) {
  return Array.isArray(value) ? value[Math.min(tier, value.length - 1)] : value;
}

const alive = (u) => !u.isDead && u.health > 0;
const sum = (list, fn) => list.reduce((s, x) => s + fn(x), 0);

/** Найбільший score, при рівності - перший у списку (юніти відсортовані за id) */
export function pickBest(list, score) {
  let best = null;
  let bestScore = -Infinity;
  for (const x of list) {
    const s = score(x);
    if (s > bestScore) {
      best = x;
      bestScore = s;
    }
  }
  return best;
}

export class SpellAdvisor {
  /** Знімок бою очима однієї команди: створюється на кожне рішення */
  constructor(spellManager, team) {
    this.sm = spellManager;
    this.team = team;
    this.perks = spellManager.perks;
    this.rules = spellManager.rules;
    this.attack = spellManager.gameManager.actionManager.actions.attack;
    this.cellWidth = spellManager.gameManager.gridManager.cellWidth;
    this.units = spellManager.aliveUnits();
    this.allies = this.units.filter((u) => u.team === team);
    this.enemies = this.units.filter((u) => u.team !== team);
    this.contacts = new Map();
    this.sides = new Map();
    for (const list of [this.allies, this.enemies]) {
      const side = {
        list,
        health: sum(list, (u) => u.health),
        rate: sum(list, (u) => this.worthRate(u)),
      };
      for (const u of list) this.sides.set(u, side);
    }
    // Скільки ще триватиме бій: поки сильніша сторона не здолає слабшу
    const [a, e] = [this.allies, this.enemies].map((l) => this.sides.get(l[0]) || { health: 0, rate: 0 });
    const kill = (health, rate) => (rate > 0 ? health / rate : Infinity);
    const contact = Math.min(Infinity, ...this.units.map((u) => this.contact(u)));
    this.timeLeft = Math.min(60, contact + Math.min(kill(e.health, a.rate), kill(a.health, e.rate)));
  }

  // ---------- Юніт у бою ----------

  shoots(u) {
    return !!u.isRanged && !!u.canShootRanged?.();
  }

  /** Шкода однієї атаки */
  strike(u, ranged = this.shoots(u)) {
    const damage = ranged ? u.bulletConfig?.bulletDamage : u.attackDamage;
    return (damage || 0) * (this.perks?.strikes(u, ranged) ?? 1);
  }

  /** Шкода за секунду; speed - у скільки разів частіше б'є */
  rate(u, { ranged = this.shoots(u), damage = 1, speed = 1 } = {}) {
    const anims = u.animator?.activeSpritesheet?.animations;
    const frames = ((ranged && anims?.range_attack) || anims?.attack)?.frames?.length || 0;
    return (this.strike(u, ranged) * damage) / ((u.attackSpeed || 1) / speed + frames / ATTACK_FRAMES_PER_SECOND);
  }

  /** Те саме разом із лікуванням аури: наскільки юніт корисний своїй армії */
  worthRate(u) {
    const aura = u.auraConfig?.healAmount ? u.auraConfig.healAmount / ((u.auraConfig.auraCooldown || 1000) / 1000) : 0;
    return this.rate(u) + aura;
  }

  opponents(u) {
    return u.team === this.team ? this.enemies : this.allies;
  }

  gap(a, b) {
    return this.attack.getMinDistanceBetweenObjects(a, b);
  }

  /** Кого юніт б'є або битиме першим */
  targetOf(u) {
    const t = u.attackTarget;
    if (t && alive(t) && t.team !== u.team) return t;
    return this.nearest(u).unit;
  }

  nearest(u) {
    let near = this.contacts.get(u);
    if (!near) {
      const unit = pickBest(this.opponents(u), (o) => -this.gap(u, o));
      near = { unit, gap: unit ? this.gap(u, unit) : Infinity };
      this.contacts.set(u, near);
    }
    return near;
  }

  /** Через скільки секунд юніт почне бити: йде сам, а ворог ближнього бою йде назустріч */
  contact(u, moveSpeed = 1, ranged = this.shoots(u)) {
    const { unit, gap } = this.nearest(u);
    if (!unit) return Infinity;
    const cells = gap - (ranged ? u.maxRangeDistance || 1 : u.attackRange || 1);
    if (cells <= 0) return 0;
    const speed = (u.moveSpeed || 0) * moveSpeed + (this.shoots(unit) ? 0 : unit.moveSpeed || 0);
    return speed > 0 ? (cells * this.cellWidth) / (speed * PIXELS_PER_SPEED) : Infinity;
  }

  /** Скільки з наступних seconds секунд юніт битиметься */
  fightTime(u, seconds, moveSpeed = 1, ranged = this.shoots(u)) {
    return Math.max(0, Math.min(seconds, this.timeLeft) - this.contact(u, moveSpeed, ranged));
  }

  /** Шкода, яку юніт отримає за seconds від тих, хто б'є саме його */
  incoming(u, seconds) {
    const total = { melee: 0, ranged: 0 };
    for (const e of this.opponents(u)) {
      if (!e.canAct || this.targetOf(e) !== u) continue;
      total[this.shoots(e) ? "ranged" : "melee"] += this.rate(e) * this.fightTime(e, seconds);
    }
    return total;
  }

  // ---------- Шкода, лікування ----------

  /**
   * Користь від зміни здоров'я юніта на amount: здоров'я небезпечнішого юніта дорожче.
   * Середній юніт своєї армії важить рівно amount.
   */
  healthWorth(u, amount, pool = u.health) {
    const side = this.sides.get(u);
    if (!side || !(side.rate > 0)) return Math.min(amount, pool);
    const rate = Math.max(this.worthRate(u), (side.rate / side.list.length) * 0.1);
    return (Math.min(amount, pool) / pool) * rate * (side.health / side.rate);
  }

  damageWorth(spellId, spell, u, value) {
    const amount = this.sm.spellDamageOn(spellId, spell, u, value);
    if (amount <= 0) return 0;
    return this.healthWorth(u, u.isClone ? u.health : amount);
  }

  // ---------- Чари ----------

  /**
   * Користь чар для господаря юніта (для шкідливих чар - від'ємна).
   * stats - як у spells.json, stun - юніт стоїть.
   */
  statWorth(u, stats, seconds, stun = false) {
    let worth = 0;
    const ranged = this.shoots(u);
    const now = u.canAct === false ? 0 : this.rate(u) * this.fightTime(u, seconds);

    if (stun) return -now;
    if (stats.blind) {
      // Сліпота спадає від першого удару: того, кого вже б'ють, сліпити марно
      return this.opponents(u).some((o) => o.attackTarget === u) ? 0 : -now / 2;
    }
    if (stats.berserk) {
      const others = this.units.filter((o) => o !== u);
      const near = pickBest(others, (o) => -this.gap(u, o));
      return near?.team === u.team ? -2 * this.strike(u, false) : 0;
    }

    // Своя шкода: сила удару, темп, час у бою
    const shoot = ranged && !stats.noShoot;
    const move = stats.moveSpeed ?? 1;
    const damage = (shoot ? stats.bulletDamage : stats.attackDamage) ?? 1;
    const speed = stats.attackSpeed ?? 1;
    // Юніт ще довго йтиме - бонус шкоди майже весь згорить, краще почекати
    const wasted = move === 1 && shoot === ranged && this.contact(u) > seconds / 2;
    if (u.canAct !== false && !wasted && (damage !== 1 || speed !== 1 || move !== 1 || shoot !== ranged)) {
      worth += this.rate(u, { ranged: shoot, damage, speed }) * this.fightTime(u, seconds, move, shoot) - now;
    }

    // Отримана шкода
    const inc = this.incoming(u, seconds);
    const defense = stats.defense ? this.defenseMultiplier(u, (u.defense || 0) + stats.defense) : 1;
    const taken = (stats.damageTaken ?? 1) * defense;
    const saved =
      inc.melee * (1 - taken * (stats.meleeDamageTaken ?? 1)) + inc.ranged * (1 - taken * (stats.rangedDamageTaken ?? 1));
    worth += Math.max(-u.health, Math.min(u.health, saved));

    if (stats.fireShield) worth += (inc.melee * stats.fireShield) / 100;
    if (stats.frenzy) {
      const target = this.targetOf(u);
      const def = u.defense || 0;
      const before = attackDefenseMultiplier(u.attack, target?.defense);
      const after = attackDefenseMultiplier((u.attack || 0) + def * stats.frenzy, target?.defense);
      worth += now * (after / before - 1);
      worth -= Math.min(u.health, inc.melee + inc.ranged) * (this.defenseMultiplier(u, 0) - 1);
    }
    if (stats.slayer && this.perks?.isSlayerTarget(stats.slayer, this.targetOf(u))) {
      worth += now * (this.perks.slayerMultiplier - 1);
    }
    return worth;
  }

  /** У скільки разів зміниться отримана шкода, якщо захист стане defense */
  defenseMultiplier(u, defense) {
    const attack = this.nearest(u).unit?.attack;
    return attackDefenseMultiplier(attack, defense) / attackDefenseMultiplier(attack, u.defense);
  }

  /**
   * Найгірше вороже закляття по одному юніту: скільки шкоди воно завдасть саме йому, на скільки
   * менше було б найкращій іншій цілі, і скільки разів його встигнуть скастувати.
   */
  threatTo(u, maxLevel, seconds) {
    let worst = null;
    for (const caster of this.sm.casters) {
      if (caster.team === u.team) continue;
      const enemy = this.sm.advisorFor(caster.team);
      const interval = caster.interval / this.sm.ticksPerSecond;
      for (const spellId of caster.spells) {
        const spell = this.rules.spells[spellId];
        if (!spell || spell.level > maxLevel || (spell.type !== "damage" && spell.type !== "debuff")) continue;
        const tier = this.rules.spellTier(caster.stats, spell);
        if (byTier(spell.target, tier) !== "enemy") continue;
        const cost = this.rules.spellCost(caster.stats, spell);
        const casts = Math.min(Math.floor(caster.mana / cost), Math.ceil(Math.min(seconds, this.timeLeft) / interval));
        if (casts < 1) continue;
        const worth = (t) => enemy.targetWorth(caster, spellId, spell, tier, t);
        const own = worth(u);
        const other = Math.max(0, ...this.sides.get(u).list.filter((x) => x !== u).map(worth));
        if (own <= other) continue;
        const threat = { worth: own, extra: own - other, casts };
        if (!worst || threat.extra * casts > worst.extra * worst.casts) worst = threat;
      }
    }
    return worst;
  }

  /** Користь закляття шкоди або чар по одному юніту */
  targetWorth(caster, spellId, spell, tier, u) {
    if (!this.sm.canReceive(spell, spellId, u)) return 0;
    if (spell.type === "damage") {
      const value = this.rules.spellValue(spell, caster.stats, spellId);
      if (!spell.jumps) return this.damageWorth(spellId, spell, u, value);
      return sum(this.sm.chainPath(u, spell, tier), (p) => this.damageWorth(spellId, spell, p.target, value * p.share));
    }
    const copies = this.sm.buffCount(u, spellId);
    if (copies >= (spell.stacks ? spell.maxStacks ?? 3 : 1)) return 0;
    const stats = byTier(spell.stats, tier) || {};
    const seconds = spell.permanent ? Infinity : this.rules.spellDuration(caster.stats, spell);
    if (spell.type === "debuff") return -this.statWorth(u, stats, seconds);
    let worth = this.statWorth(u, stats, seconds);
    if (stats.antiMagic) {
      const threat = this.threatTo(u, stats.antiMagic, seconds);
      if (threat) worth += threat.extra * threat.casts;
    }
    if (stats.mirror) {
      const threat = this.threatTo(u, Infinity, seconds);
      if (threat) worth += (threat.worth + threat.extra) * Math.min(threat.casts, stats.mirror);
    }
    if (spell.dispelHostile) worth += this.dispelWorth(u, (b) => b.team !== u.team);
    return worth;
  }

  /** Користь для господаря юніта, якщо зняти з нього чари */
  dispelWorth(u, filter) {
    const buffs = this.sm.buffs.filter((b) => b.units.includes(u) && filter(b));
    return -sum(buffs, (b) => this.statWorth(u, b.stats || {}, (b.endTick - this.sm.tick) / this.sm.ticksPerSecond, b.stun));
  }

  // ---------- Нові бійці ----------

  /** Скільки секунд проживе новий боєць зі здоров'ям health */
  survival(health) {
    const rate = this.enemies.length ? this.sides.get(this.enemies[0]).rate / Math.max(1, this.allies.length) : 0;
    return rate > 0 ? health / rate : Infinity;
  }

  // ---------- Вибір ----------

  /**
   * Найкраща ціль закляття: { targets, worth } або null, якщо кастувати нема на кого.
   */
  best(caster, spellId, spell, tier) {
    const { allies, enemies, sm } = this;
    if (!enemies.length || !allies.length) return null;
    const value = this.rules.spellValue(spell, caster.stats, spellId);
    const seconds = this.rules.spellDuration(caster.stats, spell);
    const result = (targets, worth) => (targets.length && worth > 0 ? { targets, worth } : null);
    const single = (pool, worth) => {
      const t = pickBest(pool, worth);
      return t ? result([t], worth(t)) : null;
    };
    const each = (u) => this.targetWorth(caster, spellId, spell, tier, u);

    switch (byTier(spell.target, tier)) {
      case "enemy":
        return single(enemies, each);
      case "ally":
        return single(allies, each);
      case "allEnemies":
      case "allAllies": {
        const pool = byTier(spell.target, tier) === "allAllies" ? allies : enemies;
        const targets = pool.filter((u) => sm.canReceive(spell, spellId, u) && !sm.hasBuff(u, spellId));
        return result(targets, sum(targets, each));
      }
      case "enemyArea": {
        const options = (spell.excludeCenter ? this.units : enemies).map((center) => {
          const targets = enemies.filter(
            (u) =>
              !(spell.excludeCenter && u === center) &&
              sm.canReceive(spell, spellId, u) &&
              sm.constructor.touches(center, u, spell.radius ?? 4)
          );
          return result(targets, sum(targets, each));
        });
        return pickBest(options.filter(Boolean), (o) => o.worth);
      }
      // Обидві сторони: каст лише коли ворог втратить більше, ніж свої
      case "allNonUndead":
      case "allUnits": {
        const spared = (u) => byTier(spell.target, tier) === "allNonUndead" && PerkSystem.hasTag(u, "undead");
        const targets = this.units.filter((u) => !spared(u) && sm.canReceive(spell, spellId, u));
        return result(targets, sum(targets, (u) => (u.team === this.team ? -1 : 1) * each(u)));
      }
      case "woundedAlly":
      case "allWoundedAllies": {
        const hostile = (b) => b.team !== this.team;
        const needs = (u) => u.health < u.maxHealth * WOUNDED_SHARE || sm.hostileOn(u, this.team);
        const worth = (u) =>
          this.healthWorth(u, Math.min(value, u.maxHealth - u.health), u.maxHealth) +
          (spell.dispel ? this.dispelWorth(u, hostile) : 0);
        const pool = allies.filter(needs);
        if (byTier(spell.target, tier) === "woundedAlly") return single(pool, worth);
        return pool.length ? result(allies, sum(allies, worth)) : null;
      }
      case "deadAlly": {
        const worth = (u) => {
          const health = Math.min(value, u.maxHealth);
          return health + this.rate(u) * Math.min(this.timeLeft, this.survival(health));
        };
        return single(sm.raisableAllies(this.team, spell), worth);
      }
      case "cloneAlly": {
        if (caster.activeClone && !caster.activeClone.isDead) return null;
        const maxTier = byTier(spell.maxTier, tier) ?? 4;
        // Двійник зникає від першого удару: стрілець стріляє весь час чар, ближній бій - удар
        const worth = (u) => {
          const fight = this.fightTime(u, seconds);
          return this.shoots(u) ? this.rate(u) * fight : Math.min(this.strike(u, false), this.rate(u) * fight);
        };
        return single(allies.filter((u) => !u.isSummoned && sm.constructor.tierNumber(u) <= maxTier), worth);
      }
      case "summon": {
        if (caster.summonType) return null; // раз за бій, одна стихія
        const unit = sm.summonConfig(spell.unit, this.team);
        if (!unit) return null;
        const rate = (unit.attackDamage || 0) / (unit.attackSpeed || 1);
        const health = unit.health || 0;
        const worth = value * (health + rate * Math.min(this.timeLeft, this.survival(health)));
        // біля свого юніта, найближчого до ворогів
        return result([pickBest(allies, (u) => -this.nearest(u).gap)], worth);
      }
      // Розвіювання не чіпає чар до кінця бою
      case "dispelAlly":
      case "dispelAny":
      case "dispelAll": {
        const mode = byTier(spell.target, tier);
        const gain = (u) => (u.team === this.team ? 1 : -1) * this.dispelWorth(u, (b) => b.endTick !== Infinity);
        if (mode === "dispelAlly") return single(allies, gain);
        if (mode === "dispelAny") return single(this.units, gain);
        const targets = this.units.filter((u) => sm.buffs.some((b) => b.units.includes(u) && b.endTick !== Infinity));
        return result(targets, sum(targets, gain));
      }
      default:
        return null;
    }
  }
}
