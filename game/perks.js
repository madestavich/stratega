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
 *  strikesTwice                      б'є двічі за атаку (другий удар - з тими самими перками)
 *  shootsTwice                       стріляє двічі за постріл
 *  manaDrain {amount, every}         кожен N-й удар забирає ману ворожого героя
 *  magicChannel {percent}            свій герой отримує % мани, витраченої ворожим (раз на сторону)
 *  rebirth {percent, delaySeconds}   раз за бій відроджується з % здоров'я (Фенікс)
 *  resurrectAlly {percent, delaySeconds}  раз за бій воскрешає найсильнішого полеглого союзника (Архангел)
 *  summonDemon {unit, delaySeconds}  раз за бій піднімає полеглого союзника як Демона (Пітлорд)
 *  caster {spells, mastery, power, casts, firstSeconds}  чаклує сам (SpellManager.updateUnitCasters)
 *  naturalMirror {every}             кожне N-те вороже закляття відбивається (Феєричний дракон)
 *  tag {tag}                         undead / unliving / elemental / mindImmune (для довідки й заклять)
 *
 * Юніти посеред бою: воскресіння повертає того самого юніта (той самий id); викликаний
 * Демон створюється через ObjectManager.spawnBattleUnit з id = найбільший + 1.
 * Снаряд по площі (races.json bulletConfig): aoeRadius, aoeDamageMultiplier, hitEffect,
 * aoeHitsAllies (б'є і своїх), aoeSkipUndead (нежить не зачіпає) - хмара Ліча, куля Магога.
 * "Раунд" Heroes 3 = progression.magic.roundSeconds секунд бою.
 */

const TICKS_PER_SECOND = 12;

// Закляття Вбивця: проти кого діє на рівнях 1/2/3 (Basic/Advanced/Expert)
const SLAYER_TARGETS = [
  ["behemoth", "ancient_behemoth", "red_dragon", "black_dragon", "green_dragon", "gold_dragon", "bone_dragon",
    "ghost_dragon", "rust_dragon", "crystal_dragon", "azure_dragon", "faerie_dragon", "hydra", "chaos_hydra",
    "firebird", "phoenix"],
  ["angel", "archangel", "devil", "archdevil"],
  ["giant", "titan"],
];
const MIND_IMMUNE_TAGS = ["undead", "unliving", "elemental", "mindImmune"];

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

  static hasTag(unit, tag) {
    return (unit?.perks || []).some((p) => p.type === "tag" && p.tag === tag);
  }

  /** Скільки ударів за одну атаку (подвійна атака / подвійний постріл) */
  strikes(unit, ranged) {
    if (!unit?.perks?.length) return 1;
    return PerkSystem.find(unit, ranged ? "shootsTwice" : "strikesTwice") ? 2 : 1;
  }

  /** Тривалість "раунду" Heroes 3 у тіках бою */
  roundTicks() {
    const sec = this.gameManager?.progressionRules?.magic?.roundSeconds ?? 4;
    return Math.max(1, Math.round(sec * TICKS_PER_SECOND));
  }

  casterOf(team) {
    return (this.spells?.casters || []).find((c) => c.team === team) || null;
  }

  /** Ворожий герой витратив ману: Фамільяри (магічний канал) повертають частку своєму герою */
  onManaSpent(caster, cost) {
    if (!caster || !(cost > 0)) return;
    const om = this.gameManager?.objectManager;
    if (!om) return;
    let percent = 0;
    for (const u of [...om.objects, ...om.enemyObjects]) {
      if (u.isDead || u.team === caster.team) continue;
      const ch = PerkSystem.find(u, "magicChannel");
      if (ch) percent = Math.max(percent, ch.percent ?? 20);
    }
    if (!percent) return;
    const own = this.casterOf(caster.team === 1 ? 2 : 1);
    if (own) own.mana = Math.min(own.maxMana, own.mana + Math.floor((cost * percent) / 100));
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
    if (!attacker?.perks?.length && !attacker?.slayerLevel) return 1;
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
    // Вбивця (закляття): атака +8 ≈ +40% шкоди проти великих істот
    if (this.isSlayerTarget(attacker.slayerLevel, target)) mult *= this.slayerMultiplier;
    const blow = PerkSystem.find(attacker, "deathBlow");
    if (blow && n % (blow.every || 5) === 0) mult *= 2;
    const luck = PerkSystem.find(attacker, "luck");
    if (luck && n % (luck.every || 24) === 0) mult *= 2;
    return mult;
  }

  get slayerMultiplier() {
    return 1.4;
  }

  /** Чи діє закляття Вбивця рівня level (1-3) проти цієї істоти */
  isSlayerTarget(level, target) {
    if (!level) return false;
    const index = SLAYER_TARGETS.findIndex((list) => list.includes(target?.unitType));
    return index >= 0 && index < level;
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
    const drain = PerkSystem.find(attacker, "manaDrain");
    if (drain && n % (drain.every || 1) === 0) {
      const enemy = this.casterOf(target.team);
      if (enemy) enemy.mana = Math.max(0, enemy.mana - (drain.amount ?? 2));
    }
    // Сліпота спадає від удару; берсерк - після своєї атаки
    if (!target.isDead) this.spells?.breakOnHit(target);
    if (attacker.berserk) this.spells?.endBerserk(attacker);
    const shield = PerkSystem.find(target, "fireShield");
    const shieldPercent = Math.max(shield ? shield.percent ?? 20 : 0, target.fireShieldPercent || 0);
    if (shieldPercent > 0 && isMelee && !attacker.isDead && damage > 0) {
      this.pureDamage(attacker, (damage * shieldPercent) / 100, target.team);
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
          next: this.tick + this.roundTicks(),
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
    // Антимагія: закляття до цього рівня не діють
    if (unit?.antiMagicLevel && (spell?.level || 1) <= unit.antiMagicLevel) return false;
    // Закляття розуму (Сліпота, Берсерк, Забудькуватість)
    if (spell?.mind && MIND_IMMUNE_TAGS.some((t) => PerkSystem.hasTag(unit, t))) return false;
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

  // ---------- Юніти, що повертаються в бій ----------

  secondsToTicks(sec) {
    return Math.max(1, Math.round(sec * TICKS_PER_SECOND));
  }

  /**
   * Кожен тік бою, перед перевіркою кінця бою: помічає нові смерті й планує відродження,
   * щоб останній Фенікс на полі не закінчував бій.
   */
  resolveDeaths() {
    const om = this.gameManager?.objectManager;
    if (!om) return;
    const units = [...om.objects, ...om.enemyObjects].sort((a, b) => a.id - b.id);
    for (const u of units) {
      if (!u.isDead || u._deathTick !== undefined) continue;
      u._deathTick = this.tick;
      const rb = PerkSystem.find(u, "rebirth");
      if (rb && !u._rebirthUsed) {
        u._rebirthUsed = true;
        u._reviveAt = this.tick + this.secondsToTicks(rb.delaySeconds ?? 2);
        u._revivePercent = rb.percent ?? 30;
      }
    }
  }

  /** Полеглий союзник, якого можна повернути (живі істоти, не нежить/елементалі/неживі) */
  canRaise(dead, team, delayTicks) {
    return (
      dead.team === team &&
      dead.isDead &&
      !dead._consumed &&
      dead._reviveAt === undefined &&
      dead._deathTick !== undefined &&
      this.tick - dead._deathTick >= delayTicks &&
      !PerkSystem.hasTag(dead, "undead") &&
      !PerkSystem.hasTag(dead, "elemental") &&
      !PerkSystem.hasTag(dead, "unliving")
    );
  }

  /** Найсильніший: дорожчий, потім більше здоров'я, потім менший id */
  static strongest(list) {
    return [...list].sort((a, b) => (b.cost || 0) - (a.cost || 0) || (b.maxHealth || 0) - (a.maxHealth || 0) || a.id - b.id)[0] || null;
  }

  updateRevivals(units) {
    for (const u of units) {
      if (u.isDead && u._reviveAt !== undefined && this.tick >= u._reviveAt) {
        if (!this.revive(u, u._revivePercent ?? 30)) u._reviveAt = this.tick + 1; // нема місця - пробуємо далі
      }
    }
    for (const a of units) {
      if (a.isDead) continue;
      const res = PerkSystem.find(a, "resurrectAlly");
      if (res && !a._resurrectUsed) {
        const target = PerkSystem.strongest(units.filter((d) => this.canRaise(d, a.team, this.secondsToTicks(res.delaySeconds ?? 1))));
        if (target && this.revive(target, res.percent ?? 50)) a._resurrectUsed = true;
      }
      const sum = PerkSystem.find(a, "summonDemon");
      if (sum && !a._summonUsed) {
        const corpse = PerkSystem.strongest(units.filter((d) => this.canRaise(d, a.team, this.secondsToTicks(sum.delaySeconds ?? 1))));
        if (corpse && this.raiseAs(corpse, sum.unit || "demon")) a._summonUsed = true;
      }
    }
  }

  /** Найближча вільна клітинка для юніта (кільцями, детермінований порядок) */
  freeCellNear(unit, col, row) {
    const grid = this.gameManager?.objectManager?.gridManager || unit.gridManager;
    if (!grid?.canPlaceAt) return { col, row };
    const shape = { gridWidth: unit.gridWidth || 1, gridHeight: unit.gridHeight || 1, expansionDirection: unit.expansionDirection };
    for (let r = 0; r <= 10; r++) {
      for (let dr = -r; dr <= r; dr++) {
        for (let dc = -r; dc <= r; dc++) {
          if (Math.max(Math.abs(dc), Math.abs(dr)) !== r) continue;
          if (grid.canPlaceAt(shape, col + dc, row + dr)) return { col: col + dc, row: row + dr };
        }
      }
    }
    return null;
  }

  /** Повертає полеглого юніта в бій з % здоров'я (без чар і станів) */
  revive(u, percent, hp = null) {
    const om = this.gameManager?.objectManager;
    const cell = this.freeCellNear(u, u.gridCol, u.gridRow);
    if (!cell) return false;
    const sm = this.spells;
    if (sm) {
      for (const b of sm.buffs) b.units = b.units.filter((x) => x !== u);
      sm.buffs = sm.buffs.filter((b) => b.units.length > 0);
      u.isDead = false; // щоб перерахунок не лишив canAct = false
      sm.recalculateUnit(u);
    }
    this.dots = this.dots.filter((d) => d.unit !== u);
    u.gridCol = cell.col;
    u.gridRow = cell.row;
    u.updatePositionFromGrid?.();
    u.isDead = false;
    u.canAct = true;
    u.health = Math.max(1, Math.min(u.maxHealth, hp ?? (u.maxHealth * percent) / 100));
    u.isAttacking = false;
    u.isRangedAttack = false;
    u.attackTarget = null;
    u.attackDamageDealt = false;
    u.isMoving = false;
    u.currentPath = null;
    u.nextGridPosition = null;
    u.moveTarget = u.groupMoveTarget ? { ...u.groupMoveTarget } : null;
    u.attackCooldown = 0;
    u._joustPos = { col: u.gridCol, row: u.gridRow };
    u._joustCells = 0;
    delete u._deathTick;
    delete u._reviveAt;
    const anims = u.animator?.activeSpritesheet?.animations;
    if (anims) u.animator.restartAnimation(anims.idle ? "idle" : Object.keys(anims)[0]);
    om?.updateGridWithAllObjects();
    sm?.effect(u, "healing");
    return true;
  }

  /** Тіло полеглого союзника стає новим юнітом (Демон Пітлорда) */
  raiseAs(corpse, unitType) {
    const om = this.gameManager?.objectManager;
    if (!om?.spawnBattleUnit) return false;
    const probe = { gridWidth: 2, gridHeight: 2, ...(om.baseConfigFor?.(unitType) || {}) };
    const cell = this.freeCellNear(probe, corpse.gridCol, corpse.gridRow);
    if (!cell) return false;
    const unit = om.spawnBattleUnit(unitType, corpse.team, cell.col, cell.row);
    if (!unit) return false;
    corpse._consumed = true;
    corpse.hidden = true;
    unit.health = Math.min(unit.maxHealth, corpse.maxHealth || unit.maxHealth);
    unit._perkHits = 0;
    unit._joustCells = 0;
    unit._joustPos = { col: unit.gridCol, row: unit.gridRow };
    unit.attackCooldown = 0;
    this.spells?.effect(unit, "healing");
    return true;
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
      delete u._deathTick;
      delete u._reviveAt;
      u._rebirthUsed = false;
      u._resurrectUsed = false;
      u._summonUsed = false;
      delete u._castsLeft;
      u._mirrorCount = 0;
      u._joustPos = { col: u.gridCol, row: u.gridRow };
    }
  }

  /** Один анімаційний тік бою (той самий, що в SpellManager) */
  update() {
    this.tick++;
    const om = this.gameManager?.objectManager;
    if (!om) return;
    const units = [...om.objects, ...om.enemyObjects].sort((a, b) => a.id - b.id);

    // Повернення в бій: відродження, воскресіння, виклик Демонів
    this.updateRevivals(units);

    // Розгін для таранного удару
    for (const u of units) {
      if (u.isDead || !PerkSystem.find(u, "jousting")) continue;
      const prev = u._joustPos || { col: u.gridCol, row: u.gridRow };
      u._joustCells = (u._joustCells || 0) + Math.abs(u.gridCol - prev.col) + Math.abs(u.gridRow - prev.row);
      u._joustPos = { col: u.gridCol, row: u.gridRow };
    }

    // Регенерація - раз на "раунд"
    if (this.tick - this.lastRegenTick >= this.roundTicks()) {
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
      d.next = this.tick + this.roundTicks();
      this.pureDamage(d.unit, d.amount, d.team);
    }
    this.dots = this.dots.filter((d) => d.left > 0 && !d.unit.isDead);
  }
}
