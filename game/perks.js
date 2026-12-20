/**
 * Перки істот (особливості з docs/heroes3/creatures.md) у бою в реальному часі.
 *
 * Дані: game_configs/perks.json -> { units: { unitKey: [ { type, ... } ] } }.
 * Детермінізм: усе рахується на анімаційних тіках бою або в момент удару,
 * а "шанс" з Heroes 3 замінено лічильником ударів (кожен N-й удар), тому
 * результат однаковий в обох гравців. Тимчасові ефекти (прокляття, скам'яніння,
 * сліпота, отрута...) живуть у списку чар SpellManager і знімаються там само.
 *
 * Типи перків:
 *  hates {targets, bonus}            +bonus% шкоди по вказаних істотах (ненависть, елементалі)
 *  jousting {perCell}                таранний удар: +perCell% за кожну "клітинку Heroes 3" розгону
 *  joustImmune                       таранний удар по ньому не діє
 *  ignoreDefense {percent}           ігнорує частину захисту цілі
 *  deathBlow {every}                 кожен N-й удар - подвійна шкода
 *  luck {every}                      кожен N-й удар - подвійна шкода (удача)
 *  spellResist {percent}             менше шкоди від заклять
 *  spellImmune {maxLevel|school|spells}  закляття не діють
 *  spellVulnerable {spells, multiplier}  більше шкоди від заклять
 *  resistAura {percent, radius}      союзники поруч отримують менше шкоди від заклять
 *  regeneration {percent}            відновлює % здоров'я кожен раунд
 *  lifeDrain {percent}               лікується на % завданої шкоди
 *  fireShield {percent}              повертає % шкоди ближнього бою нападнику
 *  breath / attackAllAdjacent / threeHeads   удар по кількох клітинках (area attack)
 *  onHit {effect, every, ...}        ефект на ціль: curse, petrify, blind, paralyze, bind,
 *                                    poison, disease, aging, acid, dispel, weakness,
 *                                    deathStare, lightning
 *  tag {tag}                         undead / unliving / elemental / mindImmune (для довідки й заклять)
 */

const TICKS_PER_SECOND = 12;

export class PerkSystem {
  constructor(data = {}) {
    this.units = data.units || {};
    this.gameManager = null;
    this.dots = [];
    this.tick = 0;
    this.lastRegenTick = 0;
  }

  static async load(baseUrl = "") {
    try {
      const res = await fetch(`${baseUrl}/game_configs/perks.json`);
      return new PerkSystem(res.ok ? await res.json() : {});
    } catch (e) {
      console.error("Не вдалося завантажити perks.json", e);
      return new PerkSystem({});
    }
  }

  perksFor(unitType) {
    return this.units[unitType] || [];
  }

  static find(unit, type) {
    return (unit?.perks || []).find((p) => p.type === type) || null;
  }

  static all(unit, type) {
    return (unit?.perks || []).filter((p) => p.type === type);
  }

  /**
   * Додає перки до конфігу юніта (на копії): список перків і готові
   * поля бою, які вже вміє рушій (area attack, вампіризм).
   */
  applyToConfig(cfg, unitType) {
    const perks = this.perksFor(unitType);
    if (!perks.length) return cfg;
    cfg.perks = JSON.parse(JSON.stringify(perks));
    // Сила атаки по кількох клітинках - тільки якщо в юніта ще немає своєї
    if (!cfg.areaAttack) {
      if (perks.some((p) => p.type === "breath")) {
        cfg.areaAttack = true;
        cfg.areaAttackParameters = { pattern: "line", damageMultiplier: 1, range: { horizontal: 3 } };
      } else if (perks.some((p) => p.type === "attackAllAdjacent")) {
        cfg.areaAttack = true;
        cfg.areaAttackParameters = { pattern: "adjacent", damageMultiplier: 1, range: { horizontal: 2 } };
      } else if (perks.some((p) => p.type === "threeHeads")) {
        cfg.areaAttack = true;
        cfg.areaAttackParameters = { pattern: "triangle", damageMultiplier: 1, range: { horizontal: 2 } };
      }
    }
    const drain = perks.find((p) => p.type === "lifeDrain");
    if (drain) {
      cfg.vampirism = true;
      cfg.vampirismPercent = drain.percent ?? 100;
    }
    return cfg;
  }

  // ---------- Удари ----------

  /** Захист цілі з урахуванням "ігнорує N% захисту" */
  effectiveDefense(attacker, target) {
    const ig = PerkSystem.find(attacker, "ignoreDefense");
    const def = target?.defense || 0;
    return ig ? def * (1 - (ig.percent || 0) / 100) : def;
  }

  /** Скільки клітинок сітки - це одна клітинка поля Heroes 3 (приблизно місце однієї істоти) */
  hexCells() {
    return 2;
  }

  /**
   * Множник шкоди від перків нападника на момент удару.
   * Рахує удари (для "кожен N-й удар"), тому викликати рівно раз на удар.
   */
  hitMultiplier(attacker, target) {
    if (!attacker?.perks?.length) return 1;
    attacker._perkHits = (attacker._perkHits || 0) + 1;
    const n = attacker._perkHits;
    let mult = 1;
    for (const p of PerkSystem.all(attacker, "hates")) {
      if ((p.targets || []).includes(target?.unitType)) mult *= 1 + (p.bonus ?? 50) / 100;
    }
    const joust = PerkSystem.find(attacker, "jousting");
    if (joust && !attacker.isRangedAttack) {
      if (!PerkSystem.find(target, "joustImmune")) {
        const hexes = (attacker._joustCells || 0) / this.hexCells();
        mult *= 1 + Math.min(0.75, ((joust.perCell ?? 5) * Math.floor(hexes)) / 100);
      }
      attacker._joustCells = 0;
    }
    const blow = PerkSystem.find(attacker, "deathBlow");
    if (blow && n % (blow.every || 5) === 0) mult *= 2;
    const luck = PerkSystem.find(attacker, "luck");
    if (luck && n % (luck.every || 24) === 0) mult *= 2;
    return mult;
  }

  /** Ефекти після удару: перки нападника на ціль і вогняний щит цілі */
  afterHit(attacker, target, damage, isMelee) {
    if (!attacker || !target) return;
    const n = attacker._perkHits || 0;
    if (!target.isDead && target.health > 0) {
      for (const p of PerkSystem.all(attacker, "onHit")) {
        if (n % (p.every || 1) === 0) this.applyOnHit(attacker, target, p);
      }
    }
    const shield = PerkSystem.find(target, "fireShield");
    if (shield && isMelee && !attacker.isDead && damage > 0) {
      this.pureDamage(attacker, (damage * (shield.percent ?? 20)) / 100, target.team);
    }
  }

  get spells() {
    return this.gameManager?.spellManager || null;
  }

  status(attacker, target, id, stats, seconds, extra = {}) {
    const sm = this.spells;
    if (!sm) return;
    // той самий ефект оновлює тривалість, а не накладається
    const endTick = extra.permanent ? Infinity : sm.tick + Math.round((seconds || 3) * TICKS_PER_SECOND);
    const existing = sm.buffs.find((b) => b.spellId === id && b.units.length === 1 && b.units[0] === target);
    if (existing && !extra.stacks) {
      existing.endTick = Math.max(existing.endTick, endTick);
      return;
    }
    sm.buffs.push({ team: attacker.team, spellId: id, hostile: true, stats, units: [target], endTick, ...extra });
    sm.recalculateUnit(target);
    // Вигляд: спрайт схожого закляття, де він є (тільки візуал)
    const visual = { perk_curse: "spell_curse", perk_weakness: "spell_weakness", perk_disease: "spell_weakness" }[id];
    if (visual) sm.effect(target, visual);
  }

  applyOnHit(attacker, target, p) {
    switch (p.effect) {
      case "curse": // мінімальна шкода
        return this.status(attacker, target, "perk_curse", { attackDamage: 0.8, bulletDamage: 0.8 }, p.seconds);
      case "weakness": // атака −6
        return this.status(attacker, target, "perk_weakness", { attackDamage: 0.7, bulletDamage: 0.7 }, p.seconds);
      case "disease": // атака й захист −2
        return this.status(attacker, target, "perk_disease", { attackDamage: 0.9, bulletDamage: 0.9, damageTaken: 1.05 }, p.seconds);
      case "petrify": // не діє, отримує вдвічі менше шкоди
        return this.status(attacker, target, "perk_petrify", { damageTaken: 0.5 }, p.seconds, { stun: true });
      case "blind":
      case "paralyze":
        return this.status(attacker, target, `perk_${p.effect}`, {}, p.seconds, { stun: true });
      case "bind": // не може рухатися, поки його б'є дендроїд
        return this.status(attacker, target, "perk_bind", { moveSpeed: 0.05 }, p.seconds);
      case "aging": // максимум здоров'я вдвічі менший
        return this.status(attacker, target, "perk_aging", { maxHealth: 0.5 }, p.seconds);
      case "acid": // захист −3 до кінця бою, сумується
        return this.status(attacker, target, "perk_acid", { defense: -(p.defense ?? 3) }, 0, { permanent: true, stacks: true });
      case "dispel": // знімає корисні чари цілі
        return this.spells?.dispelBeneficial?.(target);
      case "poison":
        this.dots.push({
          team: attacker.team,
          unit: target,
          amount: ((p.percent ?? 10) / 100) * (target.maxHealth || 0),
          left: p.ticks ?? 3,
          next: this.tick + 2 * TICKS_PER_SECOND,
        });
        return;
      case "deathStare":
        return this.pureDamage(target, ((p.percent ?? 20) / 100) * (target.maxHealth || 0), attacker.team);
      case "lightning":
        this.spells?.effect(target, "spell_lightning_bolt");
        return this.pureDamage(target, ((p.percent ?? 100) / 100) * (attacker.attackDamage || 0), attacker.team);
      default:
    }
  }

  /** Шкода без атаки/захисту (отрута, удар блискавкою, вогняний щит) - через звичайну смерть юніта */
  pureDamage(target, amount, sourceTeam = 0) {
    if (!target || target.isDead || !(amount > 0)) return;
    const attack = this.gameManager?.actionManager?.actions?.attack;
    const fake = { id: "perk", name: "perk", team: sourceTeam, attackDamage: amount, isSpell: true };
    if (attack) {
      attack.dealDamage(fake, target, 1);
      return;
    }
    target.health -= amount;
    if (target.health <= 0) {
      target.health = 0;
      target.isDead = true;
      target.canAct = false;
    } else {
      target.onDamaged?.();
    }
  }

  // ---------- Закляття ----------

  /** Чи діє закляття на юніта (імунітети) */
  spellAffects(spellId, spell, unit) {
    for (const p of PerkSystem.all(unit, "spellImmune")) {
      if (p.maxLevel && (spell?.level || 1) <= p.maxLevel) return false;
      if (p.school && spell?.school === p.school) return false;
      if (p.spells && p.spells.includes(spellId)) return false;
    }
    return true;
  }

  /** Множник шкоди закляття по юніту: опір, вразливість, аура опору союзників */
  spellDamageFactor(spellId, spell, unit, allies = []) {
    if (!this.spellAffects(spellId, spell, unit)) return 0;
    let f = 1;
    const resist = PerkSystem.find(unit, "spellResist");
    if (resist) f *= 1 - (resist.percent || 0) / 100;
    for (const p of PerkSystem.all(unit, "spellVulnerable")) {
      if ((p.spells || []).includes(spellId)) f *= p.multiplier ?? 2;
    }
    const aura = allies.find((a) => {
      const pa = PerkSystem.find(a, "resistAura");
      if (!pa || a === unit || a.isDead) return false;
      const dc = a.gridCol - unit.gridCol;
      const dr = a.gridRow - unit.gridRow;
      return dc * dc + dr * dr <= (pa.radius ?? 3) ** 2;
    });
    if (aura) f *= 1 - (PerkSystem.find(aura, "resistAura").percent || 0) / 100;
    return f;
  }

  // ---------- Тік бою ----------

  startBattle() {
    this.tick = 0;
    this.lastRegenTick = 0;
    this.dots = [];
    const om = this.gameManager?.objectManager;
    for (const u of [...(om?.objects || []), ...(om?.enemyObjects || [])]) {
      u._perkHits = 0;
      u._joustCells = 0;
      u._joustPos = { col: u.gridCol, row: u.gridRow };
    }
  }

  /** Один анімаційний тік бою (той самий, що в SpellManager) */
  update() {
    this.tick++;
    const om = this.gameManager?.objectManager;
    if (!om) return;
    const units = [...om.objects, ...om.enemyObjects].sort((a, b) => a.id - b.id);

    // Розгін для таранного удару
    for (const u of units) {
      if (u.isDead || !PerkSystem.find(u, "jousting")) continue;
      const prev = u._joustPos || { col: u.gridCol, row: u.gridRow };
      u._joustCells = (u._joustCells || 0) + Math.abs(u.gridCol - prev.col) + Math.abs(u.gridRow - prev.row);
      u._joustPos = { col: u.gridCol, row: u.gridRow };
    }

    // Регенерація - раз на "раунд" (2 с)
    if (this.tick - this.lastRegenTick >= 2 * TICKS_PER_SECOND) {
      this.lastRegenTick = this.tick;
      for (const u of units) {
        const regen = PerkSystem.find(u, "regeneration");
        if (!regen || u.isDead || u.health <= 0 || u.health >= u.maxHealth) continue;
        u.health = Math.min(u.maxHealth, u.health + ((regen.percent ?? 10) / 100) * u.maxHealth);
      }
    }

    // Отрута
    for (const d of this.dots) {
      if (d.left <= 0 || this.tick < d.next) continue;
      d.left--;
      d.next = this.tick + 2 * TICKS_PER_SECOND;
      this.pureDamage(d.unit, d.amount, d.team);
    }
    this.dots = this.dots.filter((d) => d.left > 0 && !d.unit.isDead);
  }
}
