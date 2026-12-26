/**
 * Панелі прокачки за концепцією Heroes 3.
 *  - Юніти 2 рівня: окрема іконка в списку, відкривається один раз за плату;
 *    юніти 1 рівня на полі покращуються за різницю в ціні: вибрані, усі одного типу
 *    (панель вибору під полем) або всі одного типу кнопкою на іконці 2 рівня.
 *  - Герой: найм героя свого міста, клас, первинні й вторинні навички, вибір навички на новому рівні.
 *  - Магія: книга заклять за школами, Мудрість, мана, автокаст у бою.
 * Усе зберігається разом з юнітами гравця (див. game/progression.js).
 */

import { PRIMARY, SKILL_LEVEL_NAMES } from "../game/progression.js";

const PRIMARY_NAMES = {
  attack: "Атака",
  defense: "Захист",
  power: "Сила магії",
  knowledge: "Знання",
};
const SCHOOL_NAMES = {
  all: "Усі школи",
  air: "Повітря",
  earth: "Земля",
  fire: "Вогонь",
  water: "Вода",
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Портрет героя поруч із заголовком; без портрета - лише заголовок */
function heroHeader(portrait, titleNode) {
  const head = el("div", "prog-hero-head");
  if (portrait) {
    const img = el("img", "prog-portrait");
    img.src = portrait;
    img.alt = "";
    head.appendChild(img);
  }
  head.appendChild(titleNode);
  return head;
}

export class ProgressionPanels {
  constructor(gameManager, interfaceManager) {
    this.gm = gameManager;
    this.ui = interfaceManager;
    this.heroPanel = document.getElementById("hero-panel");
    this.magicPanel = document.getElementById("magic-panel");
    this.selectionPanel = document.getElementById("selection-panel");
    this.busy = false;
  }

  get rules() {
    return this.gm.progressionRules;
  }

  get progress() {
    return this.gm.objectManager.playerProgress;
  }

  get player() {
    return this.gm.player;
  }

  canChangeNow() {
    if (this.gm.isBattleInProgress) {
      alert("Під час бою це недоступно. Дочекайтеся наступного раунду.");
      return false;
    }
    return !this.busy;
  }

  render() {
    if (!this.rules) return;
    this.renderHero();
    this.renderMagic();
    this.refreshUpgrades();
  }

  /** Кнопки покращення: залежать від юнітів на полі, вибору й золота */
  refreshUpgrades() {
    this.refreshUpgradeBadges();
    this.renderSelection();
  }

  // ---------- Збереження ----------

  async spendGold(amount) {
    if (amount <= 0) return true;
    if (this.player.money < amount) {
      alert(`Недостатньо золота. Потрібно: ${amount}, є: ${this.player.money}`);
      return false;
    }
    this.player.money -= amount;
    try {
      await this.player.saveMoneyToDatabase();
    } catch (e) {
      this.player.money += amount;
      console.error("Не вдалося зберегти золото", e);
      return false;
    }
    this.ui.updatePlayerResources(this.player);
    return true;
  }

  /** Зберігає прокачку і перезавантажує юнітів, щоб нові характеристики діяли одразу */
  async saveAndReload() {
    const om = this.gm.objectManager;
    const input = this.gm.inputManager;
    // Юніти створюються заново: вибір відновлюємо за клітинками
    const cell = (u) => `${u.gridCol},${u.gridRow}`;
    const selected = new Set(input.selectedUnits.map(cell));
    await om.saveObjects();
    await om.loadObjects();
    input.selectedUnits = om.objects.filter((u) => selected.has(cell(u)));
    for (const unit of [...om.objects, ...om.enemyObjects]) {
      unit.setLookDirectionByTeam?.();
    }
    om.updateGridWithAllObjects?.();
    input.restoreGroupsFromObjects();
    this.render();
    if (this.ui.selectedUnitKey) this.ui.showUnitInfo(this.ui.selectedUnitKey);
  }

  async run(action) {
    if (!this.canChangeNow()) return;
    this.busy = true;
    try {
      await action();
    } finally {
      this.busy = false;
    }
  }

  // ---------- Юніти 2 рівня ----------

  baseConfigOf(baseKey) {
    return this.gm.inputManager.getUnitConfigAndTier(baseKey)?.unitConfig || null;
  }

  displayName(baseKey, level) {
    const cfg = this.baseConfigOf(baseKey);
    if (level === 2 && cfg?.upgrade?.name) return cfg.upgrade.name;
    return this.ui.formatUnitName(baseKey);
  }

  /** Замок і ціна відкриття на іконках 2 рівня */
  refreshUpgradeBadges() {
    const icons = document.querySelectorAll("#unitMenu .unit-icon.level-2");
    icons.forEach((icon) => {
      const baseKey = icon.dataset.baseKey;
      icon.querySelector(".unit-lock")?.remove();
      icon.querySelector(".unit-level-badge")?.remove();
      icon.querySelector(".unit-upgrade-btn")?.remove();
      const cfg = this.baseConfigOf(baseKey);
      if (!cfg) return;
      icon.appendChild(el("div", "unit-level-badge", "II"));
      const name = this.displayName(baseKey, 2);
      if (this.progress.isUnlocked(baseKey)) {
        icon.classList.remove("locked");
        icon.title = `${name} (2 рівень): ${this.rules.unitCost(cfg, 2)} золота.`;
        const placed = this.placedLevel1(baseKey);
        if (placed.length) {
          const btn = el("div", "unit-upgrade-btn", `↑${placed.length}`);
          btn.title = this.upgradeLabel(baseKey, placed);
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (confirm(`${btn.title}?`)) this.upgradeUnits(placed);
          });
          icon.appendChild(btn);
        }
        return;
      }
      icon.classList.add("locked");
      const cost = this.rules.unlockCost(cfg);
      icon.appendChild(el("div", "unit-lock", `🔒 ${cost}`));
      icon.title = `${name} (2 рівень) закритий. Відкрити за ${cost} золота.`;
    });
  }

  async unlockLevel2(baseKey) {
    await this.run(async () => {
      const cfg = this.baseConfigOf(baseKey);
      if (!cfg || !this.rules.hasLevel2(cfg) || this.progress.isUnlocked(baseKey)) return;
      const cost = this.rules.unlockCost(cfg);
      const lvl1 = this.rules.levelConfig(cfg, 1);
      const lvl2 = this.rules.levelConfig(cfg, 2);
      const line = (label, a, b) => (a !== b && a !== undefined ? `\n${label}: ${a} → ${b}` : "");
      const text =
        `Відкрити «${this.displayName(baseKey, 2)}» (2 рівень «${this.displayName(baseKey, 1)}») за ${cost} золота?` +
        line("Атака/захист", `${lvl1.attack ?? 0}/${lvl1.defense ?? 0}`, `${lvl2.attack ?? 0}/${lvl2.defense ?? 0}`) +
        line("Здоров'я", lvl1.health, lvl2.health) +
        line("Атака", lvl1.attackDamage, lvl2.attackDamage) +
        line("Постріл", lvl1.bulletConfig?.bulletDamage, lvl2.bulletConfig?.bulletDamage) +
        line("Пауза між атаками, с", lvl1.attackSpeed, lvl2.attackSpeed) +
        line("Швидкість", lvl1.moveSpeed, lvl2.moveSpeed) +
        line("Ціна юніта", lvl1.cost, lvl2.cost) +
        "\n\nПісля відкриття можна ставити і 1, і 2 рівень. " +
        `Юніти 1 рівня, що вже стоять на полі, лишаються 1 рівня: їх можна покращити за ${this.rules.upgradeDiff(cfg)} золота кожного.`;
      if (!confirm(text)) return;
      if (!(await this.spendGold(cost))) return;
      this.progress.unlocked.add(baseKey);
      await this.gm.objectManager.saveObjects();
      this.render();
    });
  }

  /** Юніти гравця на полі, яких можна покращити до 2 рівня */
  placedLevel1(baseKey) {
    return this.gm.objectManager.objects.filter((u) => this.upgradeKeyOf(u) === baseKey);
  }

  /** Базовий ключ юніта 1 рівня, що має покращену істоту, інакше null */
  upgradeKeyOf(unit) {
    const info = this.gm.configLoader.getUnitInfo(unit.unitType);
    return info?.level === 1 && info.level2Key ? info.baseKey : null;
  }

  /** Скільки з цих юнітів вистачає золота покращити і скільки це коштує */
  upgradePlan(baseKey, units) {
    const diff = this.rules.upgradeDiff(this.baseConfigOf(baseKey));
    const count = diff > 0 ? Math.min(units.length, Math.floor(this.player.money / diff)) : units.length;
    return { diff, count, cost: count * diff };
  }

  upgradeLabel(baseKey, units) {
    const { diff, count, cost } = this.upgradePlan(baseKey, units);
    const name = this.displayName(baseKey, 2);
    if (!count) return `До «${name}»: бракує золота (${diff} за юніта)`;
    const amount = count < units.length ? `${count} з ${units.length}` : `${count}`;
    return `Покращити до «${name}»: ${amount} за ${cost} золота`;
  }

  /** Покращення юнітів одного типу за різницю в ціні: усіх, на кого вистачає золота */
  async upgradeUnits(units) {
    await this.run(async () => {
      const placed = units.filter((u) => this.gm.objectManager.objects.includes(u));
      const baseKey = placed.length ? this.upgradeKeyOf(placed[0]) : null;
      if (!baseKey || !this.progress.isUnlocked(baseKey)) return;
      const { count, cost } = this.upgradePlan(baseKey, placed);
      if (!count || !(await this.spendGold(cost))) return;
      // Рівень юніта - це його ключ: клітинка й група лишаються, решту дає перезавантаження
      const level2Key = this.gm.configLoader.getLevel2Key(baseKey);
      for (const unit of placed.slice(0, count)) unit.unitType = level2Key;
      await this.saveAndReload();
    });
  }

  /** Панель вибраних на полі юнітів: склад і кнопки покращення за типами */
  renderSelection() {
    const panel = this.selectionPanel;
    if (!panel || !this.rules) return;
    panel.innerHTML = "";
    const selected = this.gm.inputManager.selectedUnits;
    panel.classList.toggle("active", selected.length > 0 && !this.gm.isBattleInProgress);
    if (!selected.length) return;

    const byType = new Map();
    for (const u of selected) byType.set(u.unitType, [...(byType.get(u.unitType) || []), u]);
    for (const [unitType, units] of byType) {
      const info = this.gm.configLoader.getUnitInfo(unitType);
      const row = el("div", "selection-row");
      row.appendChild(el("span", "selection-name", `${this.displayName(info.baseKey || unitType, info.level)} ×${units.length}`));
      const baseKey = this.upgradeKeyOf(units[0]);
      if (baseKey) this.addUpgradeButtons(row, baseKey, units);
      panel.appendChild(row);
    }
  }

  addUpgradeButtons(row, baseKey, units) {
    const add = (text, action, enabled = true) => {
      const btn = el("button", "prog-btn", text);
      btn.disabled = !enabled;
      btn.addEventListener("click", action);
      row.appendChild(btn);
    };
    if (!this.progress.isUnlocked(baseKey)) {
      const cost = this.rules.unlockCost(this.baseConfigOf(baseKey));
      add(`Відкрити «${this.displayName(baseKey, 2)}»: ${cost} золота`, () => this.unlockLevel2(baseKey));
      return;
    }
    const canPay = this.upgradePlan(baseKey, units).count > 0;
    add(this.upgradeLabel(baseKey, units), () => this.upgradeUnits(units), canPay);
    const all = this.placedLevel1(baseKey);
    if (canPay && all.length > units.length) {
      const { count, cost } = this.upgradePlan(baseKey, all);
      add(`Усіх на полі: ${count} за ${cost}`, () => this.upgradeUnits(all));
    }
  }

  // ---------- Герой ----------

  renderHero() {
    const panel = this.heroPanel;
    if (!panel) return;
    panel.innerHTML = "";
    const box = el("div", "prog-panel");
    panel.appendChild(box);

    const hero = this.progress.hero;
    if (!hero || !this.rules.heroDef(hero.id)) {
      this.renderHireList(box);
      return;
    }

    const stats = this.rules.heroStats(hero);
    const levelUp = this.gm.heroLevelUp;
    const titleBlock = el("div");
    titleBlock.appendChild(el("div", "prog-title", stats.name));
    titleBlock.appendChild(
      el("div", "prog-note", `${stats.title} (${stats.className}), ${stats.kind === "magic" ? "маг" : "воїн"}`)
    );
    box.appendChild(heroHeader(stats.portrait, titleBlock));
    if (levelUp) {
      box.appendChild(el("div", "prog-levelup", `Новий рівень: ${levelUp}!`));
      this.gm.heroLevelUp = null;
    }
    box.appendChild(el("div", "prog-level", `Рівень ${stats.level}`));

    const next = this.rules.nextLevelXp(stats.level);
    const bar = el("div", "prog-bar");
    const fill = el("div", "prog-bar-fill xp");
    const prev = this.rules.heroRules.levelXp?.[stats.level - 1] ?? 0;
    fill.style.width = next ? `${Math.min(100, ((stats.xp - prev) / (next - prev)) * 100)}%` : "100%";
    bar.appendChild(fill);
    box.appendChild(bar);
    box.appendChild(
      el("div", "prog-note", next ? `Досвід ${stats.xp} / ${next}` : `Досвід ${stats.xp} (максимум)`)
    );

    // Вибір навички на новому рівні
    const offer = hero.offers?.[0];
    if (offer?.length) {
      const card = el("div", "prog-card prog-offer");
      card.appendChild(
        el("div", "prog-card-title", `Оберіть навичку${hero.offers.length > 1 ? ` (ще ${hero.offers.length - 1})` : ""}`)
      );
      for (const skillId of offer) {
        const def = this.rules.skills[skillId];
        if (!def) continue;
        const nextLevel = Math.min(3, (hero.skills?.[skillId] || 0) + 1);
        const btn = el("button", "prog-btn", `${def.name}: ${SKILL_LEVEL_NAMES[nextLevel]}`);
        btn.addEventListener("click", () => this.chooseSkill(skillId));
        card.appendChild(btn);
        card.appendChild(el("div", "prog-note", this.skillText(skillId, nextLevel)));
      }
      box.appendChild(card);
    }

    const r = this.rules.heroRules;
    const grid = el("div", "prog-grid");
    const row = (label, value, hint) => {
      const line = el("div", "prog-row");
      line.appendChild(el("span", "prog-label", label));
      line.appendChild(el("span", "prog-value", String(value)));
      if (hint) line.title = hint;
      grid.appendChild(line);
    };
    row(PRIMARY_NAMES.attack, stats.attack, `+${stats.attack} до атаки кожного юніта (+5% шкоди за очко понад захист цілі)`);
    row(PRIMARY_NAMES.defense, stats.defense, `+${stats.defense} до захисту кожного юніта (−2,5% шкоди за очко понад атаку ворога)`);
    row(PRIMARY_NAMES.power, stats.power, `Сила заклять; чари діють ${this.rules.spellDuration(stats)} с`);
    row(PRIMARY_NAMES.knowledge, stats.knowledge, "Мана = знання × 10");
    row("Мана", stats.mana, "Мана на кожен бій");
    box.appendChild(grid);

    const skills = Object.entries(stats.skills).filter(([id]) => this.rules.skills[id]);
    box.appendChild(el("div", "prog-subtitle", `Навички (${skills.length}/${r.maxSkills ?? 8})`));
    if (!skills.length) box.appendChild(el("div", "prog-note", "Ще немає. Нова навичка - на кожному рівні."));
    for (const [id, lvl] of skills) {
      box.appendChild(el("div", "prog-skill", `${this.rules.skills[id].name}: ${SKILL_LEVEL_NAMES[lvl]}`));
      box.appendChild(el("div", "prog-note", this.skillText(id, lvl, stats)));
    }
    box.appendChild(el("div", "prog-spec", `Спеціальність: ${stats.specialtyText}`));
    box.appendChild(
      el("div", "prog-note", "Досвід - за здоров'я знищених ворожих юнітів. Рівні й навички - як у Heroes 3.")
    );
  }

  renderHireList(box) {
    box.appendChild(el("div", "prog-title", "Оберіть героя"));
    box.appendChild(
      el("div", "prog-note", "Герой посилює ваше військо і кастує закляття в бою. Обрати можна один раз.")
    );
    const hireCost = this.rules.heroRules.hireCost || 0;
    for (const [id, def] of this.rules.heroesForRace(this.player?.race)) {
      const cls = this.rules.classOf(def);
      const card = el("div", "prog-card");
      card.appendChild(heroHeader(def.portrait, el("div", "prog-card-title", `${def.name}, ${cls?.title || ""}`)));
      card.appendChild(el("div", "prog-note", def.description || ""));
      card.appendChild(el("div", "prog-spec", this.rules.specialtyText(def)));
      const s = cls?.start || {};
      card.appendChild(
        el("div", "prog-stats", PRIMARY.map((k) => `${PRIMARY_NAMES[k]} ${s[k] || 0}`).join(" · "))
      );
      const startSkills = Object.entries(def.startSkills || {})
        .map(([sk, lvl]) => `${this.rules.skills[sk]?.name || sk} ${SKILL_LEVEL_NAMES[lvl]}`)
        .join(", ");
      const startSpells = (def.startSpells || []).map((sp) => this.rules.spells[sp]?.name || sp).join(", ");
      card.appendChild(
        el("div", "prog-note", `Навички: ${startSkills || "-"}${startSpells ? `. Закляття: ${startSpells}` : ""}`)
      );
      const btn = el("button", "prog-btn", hireCost ? `Найняти: ${hireCost} золота` : "Найняти");
      btn.addEventListener("click", () => this.hireHero(id));
      card.appendChild(btn);
      box.appendChild(card);
    }
  }

  skillText(skillId, level, stats = null) {
    const def = this.rules.skills[skillId];
    if (!def || !level) return "";
    const v = stats ? this.rules.skillEffect(stats, skillId) : def.values?.[level - 1];
    const tierText = level >= 2 ? " і діють сильніше" : "";
    return (def.text || "").replace("{v}", v).replace("{tier}", tierText);
  }

  async hireHero(heroId) {
    await this.run(async () => {
      const def = this.rules.heroDef(heroId);
      if (!def || this.progress.hero) return;
      const hireCost = this.rules.heroRules.hireCost || 0;
      const cls = this.rules.classOf(def);
      const price = hireCost ? ` за ${hireCost} золота` : "";
      if (!confirm(`Найняти ${def.name} (${cls?.title || ""})${price}? Змінити героя потім не можна.`)) return;
      if (!(await this.spendGold(hireCost))) return;
      this.progress.hero = this.rules.newHeroState(heroId);
      await this.saveAndReload();
    });
  }

  async chooseSkill(skillId) {
    await this.run(async () => {
      if (!this.rules.chooseSkill(this.progress.hero, skillId)) return;
      await this.saveAndReload();
    });
  }

  // ---------- Магія ----------

  renderMagic() {
    const panel = this.magicPanel;
    if (!panel) return;
    panel.innerHTML = "";
    const box = el("div", "prog-panel");
    panel.appendChild(box);
    box.appendChild(el("div", "prog-title", "Книга заклять"));

    const hero = this.progress.hero;
    const stats = this.rules.heroStats(hero);
    if (!stats) {
      box.appendChild(el("div", "prog-note", "Спочатку найміть героя на вкладці «Герой»."));
      return;
    }
    box.appendChild(
      el(
        "div",
        "prog-note",
        `Мана ${stats.mana} на бій. Доступні закляття до ${stats.maxSpellLevel} рівня ` +
          "(3, 4 і 5 рівень - з Мудрістю Basic, Advanced, Expert). " +
          `Герой кастує сам, раз на ${this.rules.heroRules.castIntervalSeconds} с: обирає закляття й ціль, де користь найбільша.`
      )
    );

    const order = ["all", "air", "earth", "fire", "water"];
    const entries = Object.entries(this.rules.spells).sort(
      ([, a], [, b]) => order.indexOf(a.school) - order.indexOf(b.school) || a.level - b.level
    );
    let school = null;
    for (const [id, spell] of entries) {
      if (spell.school !== school) {
        school = spell.school;
        const mastery = school === "all" ? 0 : this.rules.spellMastery(stats, spell);
        const title = SCHOOL_NAMES[school] || school;
        box.appendChild(
          el("div", "prog-subtitle", mastery ? `${title} (${SKILL_LEVEL_NAMES[mastery]})` : title)
        );
      }
      const card = el("div", "prog-card spell");
      const learned = hero.spells.includes(id);
      const locked = !this.rules.canLearn(stats, spell);
      if (locked) card.classList.add("locked");
      card.appendChild(el("div", "prog-card-title", `${spell.name} (${spell.level} рів.)`));
      card.appendChild(el("div", "prog-note", this.rules.spellDescription(id, stats)));
      const tier = this.rules.spellTier(stats, spell);
      const mana = this.rules.spellCost(stats, spell);
      card.appendChild(el("div", "prog-stats", `Мана: ${mana} · ефект ${SKILL_LEVEL_NAMES[tier + 1]}`));
      if (!locked && mana > stats.mana) {
        card.appendChild(el("div", "prog-warning", `Герой не зможе його кастувати: має лише ${stats.mana} мани`));
      }

      if (learned) {
        const label = el("label", "prog-toggle");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !hero.disabled.includes(id);
        cb.addEventListener("change", () => this.toggleSpell(id, cb.checked, cb));
        label.appendChild(cb);
        label.appendChild(document.createTextNode(" Кастувати в бою"));
        card.appendChild(label);
      } else if (locked) {
        const need = SKILL_LEVEL_NAMES[Math.max(1, spell.level - 2)];
        card.appendChild(el("div", "prog-note", `Потрібна Мудрість ${need}`));
      } else {
        const btn = el("button", "prog-btn", `Вивчити: ${this.rules.learnCost(spell)} золота`);
        btn.addEventListener("click", () => this.learnSpell(id));
        card.appendChild(btn);
      }
      box.appendChild(card);
    }
  }

  async learnSpell(spellId) {
    await this.run(async () => {
      const spell = this.rules.spells[spellId];
      const hero = this.progress.hero;
      const stats = this.rules.heroStats(hero);
      if (!spell || !stats || hero.spells.includes(spellId)) return;
      if (!this.rules.canLearn(stats, spell)) return;
      const cost = this.rules.learnCost(spell);
      if (!confirm(`Вивчити «${spell.name}» за ${cost} золота?`)) return;
      if (!(await this.spendGold(cost))) return;
      hero.spells.push(spellId);
      await this.gm.objectManager.saveObjects();
      this.renderMagic();
    });
  }

  async toggleSpell(spellId, enabled, checkbox) {
    if (!this.canChangeNow()) {
      checkbox.checked = !enabled;
      return;
    }
    const hero = this.progress.hero;
    hero.disabled = hero.disabled.filter((s) => s !== spellId);
    if (!enabled) hero.disabled.push(spellId);
    await this.gm.objectManager.saveObjects();
  }
}
