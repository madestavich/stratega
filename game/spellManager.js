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

const TICKS_PER_SECOND = 12;
const BUFF_STATS = ["attackSpeed", "moveSpeed", "attackDamage", "bulletDamage"];

export class SpellManager {
  constructor(gameManager) {
    this.gameManager = gameManager;
    this.casters = [];
    this.buffs = [];
    this.visuals = [];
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
    this.visuals = [];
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
        .filter((id) => rules.spells[id] && rules.spells[id].level <= stats.maxSpellLevel);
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
      });
    }
    this.active = this.casters.length > 0;
  }

  stopBattle() {
    this.active = false;
  }

  /** Один анімаційний тік бою */
  update() {
    if (!this.active) return;
    this.tick++;

    // Завершуємо бафи, у яких скінчився час
    const expired = this.buffs.filter((b) => b.endTick <= this.tick);
    if (expired.length) {
      this.buffs = this.buffs.filter((b) => b.endTick > this.tick);
      const touched = new Set();
      for (const b of expired) b.units.forEach((u) => touched.add(u));
      [...touched].sort((a, b) => a.id - b.id).forEach((u) => this.recalculateUnit(u));
    }

    for (const caster of this.casters) {
      if (this.tick < caster.nextCastTick || caster.spells.length === 0) continue;
      caster.nextCastTick = this.tick + caster.interval;
      for (let i = 0; i < caster.spells.length; i++) {
        const index = (caster.nextSpell + i) % caster.spells.length;
        const spellId = caster.spells[index];
        const spell = this.rules.spells[spellId];
        if (!spell || spell.mana > caster.mana) continue;
        if (this.cast(caster, spellId, spell)) {
          caster.mana -= spell.mana;
          caster.nextSpell = (index + 1) % caster.spells.length;
          break;
        }
      }
    }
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
      const s = score(u);
      if (s > bestScore) {
        best = u;
        bestScore = s;
      }
    }
    return best;
  }

  findTargets(caster, spell) {
    const team = caster.team;
    switch (spell.target) {
      case "weakestEnemy": {
        const t = SpellManager.pickBy(this.enemies(team), (u) => -u.health);
        return t ? [t] : [];
      }
      case "strongestEnemy": {
        const t = SpellManager.pickBy(this.enemies(team), (u) => u.health);
        return t ? [t] : [];
      }
      case "mostWoundedAllyArea": {
        const minMissing = (spell.minMissingPercent ?? 25) / 100;
        const allies = this.allies(team);
        const wounded = allies.filter((u) => 1 - u.health / u.maxHealth >= minMissing);
        const center = SpellManager.pickBy(wounded, (u) => -(u.health / u.maxHealth));
        if (!center) return [];
        const r2 = (spell.radius ?? 5) ** 2;
        return allies.filter(
          (u) => u.health < u.maxHealth && SpellManager.distSq(u, center) <= r2
        );
      }
      case "densestEnemyArea": {
        const enemies = this.enemies(team);
        const r2 = (spell.radius ?? 4) ** 2;
        const center = SpellManager.pickBy(
          enemies,
          (c) => enemies.filter((u) => SpellManager.distSq(u, c) <= r2).length
        );
        if (!center) return [];
        const hit = enemies.filter((u) => SpellManager.distSq(u, center) <= r2);
        return hit.length >= (spell.minTargets ?? 1) ? hit : [];
      }
      case "allAllies": {
        // Той самий баф не накладається вдруге, поки діє
        if (this.buffs.some((b) => b.team === team && b.spellId === spell._id)) return [];
        return this.allies(team);
      }
      default:
        return [];
    }
  }

  // ---------- Каст ----------

  cast(caster, spellId, spell) {
    spell._id = spellId;
    const targets = this.findTargets(caster, spell);
    if (targets.length === 0) return false;
    const value = this.rules.spellValue(spell, caster.stats.power);

    if (spell.type === "damage") {
      if (spell.jumps) this.castChain(caster, spell, targets[0], value);
      else targets.forEach((t) => this.damage(caster, spell, t, value));
    } else if (spell.type === "heal") {
      for (const t of targets) {
        t.health = Math.min(t.maxHealth, t.health + value);
        this.effect(t, spell.effect);
      }
    } else if (spell.type === "buff") {
      const duration = Math.round((spell.durationSeconds ?? 5) * TICKS_PER_SECOND);
      this.buffs.push({
        team: caster.team,
        spellId,
        stats: spell.stats || {},
        units: targets,
        endTick: this.tick + duration,
      });
      targets.forEach((u) => this.recalculateUnit(u));
    } else {
      return false;
    }

    this.addVisual(caster, spell, targets);
    return true;
  }

  castChain(caster, spell, first, value) {
    const hit = [first];
    let current = first;
    let amount = value;
    this.damage(caster, spell, current, amount);
    for (let i = 0; i < (spell.jumps ?? 3); i++) {
      const rest = this.enemies(caster.team).filter((u) => !hit.includes(u));
      const next = SpellManager.pickBy(rest, (u) => -SpellManager.distSq(u, current));
      if (!next) break;
      amount = amount * (spell.falloff ?? 0.6);
      hit.push(next);
      this.damage(caster, spell, next, Math.round(amount));
      current = next;
    }
    spell._chain = hit;
  }

  damage(caster, spell, target, value) {
    const attackAction = this.gameManager.actionManager?.actions?.attack;
    const fakeAttacker = {
      id: `spell_${caster.team}`,
      name: spell.name,
      team: caster.team,
      attackDamage: value,
    };
    if (attackAction) {
      attackAction.dealDamage(fakeAttacker, target, 1);
    } else {
      target.health -= value;
      if (target.health <= 0) target.isDead = true;
    }
    this.effect(target, spell.effect);
  }

  effect(unit, effectName) {
    const em = this.objectManager.effectManager;
    if (!effectName || !em) return;
    try {
      em.createEffectOnUnit(unit, effectName, { loop: false, autoRemove: true });
    } catch (e) {
      // ефект тільки візуальний
    }
  }

  /** Перераховує характеристики юніта від базових значень з урахуванням активних бафів */
  recalculateUnit(unit) {
    if (!unit._spellBase) {
      unit._spellBase = {
        attackSpeed: unit.attackSpeed,
        moveSpeed: unit.moveSpeed,
        attackDamage: unit.attackDamage,
        bulletDamage: unit.bulletConfig?.bulletDamage,
      };
    }
    const mult = {};
    for (const b of this.buffs) {
      if (!b.units.includes(unit)) continue;
      for (const [k, v] of Object.entries(b.stats)) mult[k] = (mult[k] || 1) * v;
    }
    for (const key of BUFF_STATS) {
      const base = unit._spellBase[key];
      if (base === undefined || base === null) continue;
      const value = mult[key] ? scaleStat(key, base, mult[key]) : base;
      if (key === "bulletDamage") {
        if (unit.bulletConfig) unit.bulletConfig.bulletDamage = value;
      } else {
        unit[key] = value;
      }
    }
  }

  // ---------- Візуал (не впливає на бій) ----------

  heroAnchor(team) {
    const canvas = this.gameManager.canvas || this.objectManager.ctx?.canvas;
    const width = canvas?.width || 1200;
    return team === 1 ? { x: 60, y: 70 } : { x: width - 60, y: 70 };
  }

  addVisual(caster, spell, targets) {
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    const chain = spell._chain;
    spell._chain = null;
    this.visuals.push({
      start: now,
      duration: 900,
      team: caster.team,
      color: spell.visual?.color || (spell.type === "heal" ? "#7dff9a" : "#ffd24a"),
      kind: spell.visual?.kind || (spell.type === "buff" ? "aura" : "bolt"),
      targets: chain || targets,
      chain: !!chain,
      text: `${caster.stats.name}: ${spell.name}`,
    });
  }

  render(ctx) {
    if (!this.casters.length) return;
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    this.visuals = this.visuals.filter((v) => now - v.start < v.duration);

    ctx.save();
    for (const v of this.visuals) {
      const t = (now - v.start) / v.duration;
      ctx.globalAlpha = Math.max(0, 1 - t);
      ctx.strokeStyle = v.color;
      ctx.fillStyle = v.color;
      ctx.lineWidth = 3;
      const anchor = this.heroAnchor(v.team);
      if (v.kind === "aura") {
        for (const u of v.targets) {
          if (u.x === undefined) continue;
          ctx.beginPath();
          ctx.arc(u.x, u.y, 10 + 12 * t, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        let from = anchor;
        for (const u of v.targets) {
          if (u.x === undefined) continue;
          ctx.beginPath();
          ctx.moveTo(from.x, from.y);
          ctx.lineTo(u.x, u.y);
          ctx.stroke();
          if (v.chain) from = { x: u.x, y: u.y };
        }
      }
      ctx.font = "bold 14px Arial";
      ctx.textAlign = v.team === 1 ? "left" : "right";
      ctx.fillText(v.text, anchor.x + (v.team === 1 ? -40 : 40), anchor.y + 26 + 18 * t);
    }
    ctx.restore();

    // HUD героїв: ім'я і мана
    ctx.save();
    for (const c of this.casters) {
      const a = this.heroAnchor(c.team);
      const w = 120;
      const x = c.team === 1 ? a.x - 40 : a.x + 40 - w;
      const y = a.y - 40;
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
