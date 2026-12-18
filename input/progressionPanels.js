/**
 * Панелі прокачки в правому меню і кнопки покращення юнітів у лівому.
 *  - Герой: найм героя, рівень, досвід, характеристики, спеціальність.
 *  - Магія: вивчення заклять за золото, автокаст у бою, мана.
 *  - Юніти: кнопка "▲" на іконці - покращення типу юніта до 2 рівня.
 * Усе зберігається разом з юнітами гравця (див. game/progression.js).
 */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class ProgressionPanels {
  constructor(gameManager, interfaceManager) {
    this.gm = gameManager;
    this.ui = interfaceManager;
    this.heroPanel = document.getElementById("hero-panel");
    this.magicPanel = document.getElementById("magic-panel");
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
    this.refreshUpgradeBadges();
  }

  // ---------- Збереження ----------

  async spendGold(amount) {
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
    await om.saveObjects();
    await om.loadObjects();
    for (const unit of [...om.objects, ...om.enemyObjects]) {
      unit.setLookDirectionByTeam?.();
    }
    om.updateGridWithAllObjects?.();
    this.gm.inputManager?.restoreGroupsFromObjects?.();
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

  // ---------- Покращення юнітів ----------

  refreshUpgradeBadges() {
    const icons = document.querySelectorAll("#unitMenu .unit-icon");
    icons.forEach((icon) => {
      const key = icon.dataset.unitKey;
      icon.querySelector(".unit-upgrade-btn")?.remove();
      icon.querySelector(".unit-level-badge")?.remove();
      const { unitConfig, unitTier } = this.gm.inputManager.getUnitConfigAndTier(key);
      if (!unitConfig || !this.rules.isUpgradable(unitTier)) return;

      if (this.progress.upgrades.has(key)) {
        icon.appendChild(el("div", "unit-level-badge", "II"));
        icon.classList.add("upgraded");
        return;
      }
      icon.classList.remove("upgraded");
      const cost = this.rules.upgradeCost(unitConfig);
      const btn = el("div", "unit-upgrade-btn", "▲");
      btn.title = `Покращити до 2 рівня: ${cost} золота`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.upgradeUnit(key);
      });
      icon.appendChild(btn);
    });
  }

  async upgradeUnit(unitKey) {
    await this.run(async () => {
      const { unitConfig, unitTier } = this.gm.inputManager.getUnitConfigAndTier(unitKey);
      if (!unitConfig || !this.rules.isUpgradable(unitTier)) return;
      if (this.progress.upgrades.has(unitKey)) return;

      const cost = this.rules.upgradeCost(unitConfig);
      const lvl1 = this.rules.levelConfig(unitConfig, 1);
      const lvl2 = this.rules.levelConfig(unitConfig, 2);
      const name = lvl2.displayName || this.ui.formatUnitName(unitKey);
      const line = (label, a, b) => (a !== b ? `\n${label}: ${a} → ${b}` : "");
      const text =
        `Покращити «${name}» до 2 рівня за ${cost} золота?` +
        line("Здоров'я", lvl1.health, lvl2.health) +
        line("Атака", lvl1.attackDamage, lvl2.attackDamage) +
        line("Постріл", lvl1.bulletConfig?.bulletDamage, lvl2.bulletConfig?.bulletDamage) +
        line("Пауза між атаками, с", lvl1.attackSpeed, lvl2.attackSpeed) +
        line("Швидкість", lvl1.moveSpeed, lvl2.moveSpeed) +
        line("Ціна юніта", lvl1.cost, lvl2.cost) +
        "\nУсі такі юніти на полі теж стануть 2 рівня.";
      if (!confirm(text)) return;
      if (!(await this.spendGold(cost))) return;

      this.progress.upgrades.add(unitKey);
      await this.saveAndReload();
    });
  }

  // ---------- Герой ----------

  renderHero() {
    const panel = this.heroPanel;
    if (!panel) return;
    panel.innerHTML = "";
    const box = el("div", "prog-panel");
    panel.appendChild(box);

    const hero = this.progress.hero;
    if (!hero) {
      box.appendChild(el("div", "prog-title", "Оберіть героя"));
      box.appendChild(
        el("div", "prog-note", "Герой посилює ваше військо і кастує закляття в бою. Обрати можна один раз.")
      );
      for (const [id, def] of Object.entries(this.rules.heroes)) {
        const card = el("div", "prog-card");
        card.appendChild(el("div", "prog-card-title", `${def.name}, ${def.title}`));
        card.appendChild(el("div", "prog-note", def.description || ""));
        card.appendChild(el("div", "prog-spec", def.specialty?.text || ""));
        const b = def.base || {};
        card.appendChild(
          el("div", "prog-stats", `Атака ${b.attack || 0} · Захист ${b.defense || 0} · Сила ${b.power || 0} · Знання ${b.knowledge || 0}`)
        );
        const btn = el("button", "prog-btn", "Найняти");
        btn.addEventListener("click", () => this.hireHero(id));
        card.appendChild(btn);
        box.appendChild(card);
      }
      return;
    }

    const stats = this.rules.heroStats(hero);
    if (!stats) {
      box.appendChild(el("div", "prog-note", "Невідомий герой у збереженні."));
      return;
    }
    const levelUp = this.gm.heroLevelUp;
    box.appendChild(el("div", "prog-title", `${stats.name}, ${stats.title}`));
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

    const pct = this.rules.heroRules;
    const grid = el("div", "prog-grid");
    const row = (label, value, hint) => {
      const r = el("div", "prog-row");
      r.appendChild(el("span", "prog-label", label));
      r.appendChild(el("span", "prog-value", String(value)));
      if (hint) r.title = hint;
      grid.appendChild(r);
    };
    row("Атака", stats.attack, `+${stats.attack * (pct.attackPercentPerPoint ?? 3)}% шкоди юнітам`);
    row("Захист", stats.defense, `+${stats.defense * (pct.defensePercentPerPoint ?? 3)}% здоров'я юнітам`);
    row("Сила магії", stats.power, "Сильніші закляття");
    row("Знання", stats.knowledge, "Більше мани");
    row("Мана", stats.mana, "Мана на кожен бій");
    box.appendChild(grid);
    box.appendChild(el("div", "prog-spec", stats.specialty?.text || ""));
    box.appendChild(
      el("div", "prog-note", "Досвід: +1 за кожен раунд, ще +1 за перемогу.")
    );
  }

  async hireHero(heroId) {
    await this.run(async () => {
      const def = this.rules.heroes[heroId];
      if (!def || this.progress.hero) return;
      if (!confirm(`Найняти ${def.name} (${def.title})? Змінити героя потім не можна.`)) return;
      this.progress.hero = { id: heroId, xp: 0, spells: [], disabled: [] };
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
        `Мана ${stats.mana} на бій. Доступні закляття до ${stats.maxSpellLevel} рівня. ` +
          "Герой сам кастує вибрані закляття по черзі."
      )
    );

    for (const [id, spell] of Object.entries(this.rules.spells)) {
      const card = el("div", "prog-card spell");
      const learned = hero.spells.includes(id);
      const locked = spell.level > stats.maxSpellLevel;
      if (locked) card.classList.add("locked");
      card.appendChild(el("div", "prog-card-title", `${spell.name} (${spell.level} рів.)`));
      card.appendChild(el("div", "prog-note", this.rules.spellDescription(id, stats.power)));
      card.appendChild(el("div", "prog-stats", `Мана: ${spell.mana}`));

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
        const needLevel = (spell.level - 1) * 2 + 1;
        card.appendChild(el("div", "prog-note", `Потрібен ${needLevel} рівень героя`));
      } else {
        const btn = el("button", "prog-btn", `Вивчити: ${spell.learnCost} золота`);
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
      if (spell.level > stats.maxSpellLevel) return;
      if (!confirm(`Вивчити «${spell.name}» за ${spell.learnCost} золота?`)) return;
      if (!(await this.spendGold(spell.learnCost))) return;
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
