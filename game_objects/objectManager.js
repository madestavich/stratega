import { GameObject, resetObjectIdCounter } from "../import.js";
import { EffectManager } from "../import.js";
import { ArmyProgress } from "../game/progression.js";

export class ObjectManager {
  constructor(ctx, gridManager, configLoader, spriteLoader) {
    this.ctx = ctx;
    this.gridManager = gridManager;
    this.configLoader = configLoader;
    this.spriteLoader = spriteLoader;
    this.objects = [];
    this.enemyObjects = [];
    this.particles = [];
    this.nextParticleId = 0; // Counter for deterministic particle IDs
    this.effectManager = new EffectManager(ctx, configLoader, spriteLoader); // Менеджер ефектів
    this.currentRoomId = null;
    this.isCreator = null; // Додаємо прапорець, чи це creator
    this.unitGroups = {}; // Групи юнітів: { groupId: { actionPriorities, moveTarget } }

    // Прокачка (покращення юнітів, герой, закляття) - див. game/progression.js
    this.rules = null; // ProgressionRules, встановлює gameManager
    this.playerProgress = new ArmyProgress();
    this.enemyProgress = new ArmyProgress();
  }

  /**
   * Підсумковий конфіг юніта: рівень (покращення) + бонуси героя власника.
   * Повертає копію, races.json не змінюється.
   */
  resolveUnitConfig(unitType, baseConfig, isPlayer = true) {
    if (!baseConfig) return null;
    const progress = isPlayer ? this.playerProgress : this.enemyProgress;
    if (!this.rules) {
      return { ...JSON.parse(JSON.stringify(baseConfig)), level: 1 };
    }
    // Рівень юніта визначає його ключ: "pikeman" - 1 рівень, "halberdier" - 2
    const level = this.configLoader.getUnitInfo?.(unitType)?.level || 1;
    const cfg = this.rules.levelConfig(baseConfig, level);
    const heroStats = this.rules.heroStats(progress.hero);
    const resolved = this.rules.applyHeroBonuses(cfg, heroStats);
    // Перки істоти (ненависть, імунітети, отрута...) - за ключем юніта, 1 і 2 рівень окремо
    return this.perks ? this.perks.applyToConfig(resolved, unitType) : resolved;
  }

  /** Спрайт для юніта: окремий спрайт 2 рівня, якщо він є, інакше базовий */
  async getSpriteConfigFor(unitType, resolvedConfig) {
    const upgradedKey = resolvedConfig?.spriteKey;
    if (upgradedKey) {
      await this.spriteLoader.loadSprites(upgradedKey);
      const upgraded = this.configLoader.getConfig(upgradedKey);
      const sheet = upgraded && upgraded[Object.keys(upgraded)[0]];
      if (sheet && !sheet.isPlaceholder) return upgraded;
    }
    if (!this.configLoader.getConfig(unitType)) {
      await this.spriteLoader.loadSprites(unitType);
    }
    return this.configLoader.getConfig(unitType);
  }

  async createObject(objectType, objectConfig, team, gridCol, gridRow) {
    // Рівень і бонуси героя рахуються від базового конфігу з races.json
    const baseConfig =
      this.gameManager?.inputManager?.getUnitConfigAndTier(objectType)
        ?.unitConfig || objectConfig;
    objectConfig = this.resolveUnitConfig(objectType, baseConfig, true);

    // Отримуємо конфігурацію спрайту (завантажується за потреби)
    const spriteConfig = await this.getSpriteConfigFor(objectType, objectConfig);

    if (!spriteConfig) {
      console.error(`Sprite config for "${objectType}" not found`);
      return null;
    }

    objectConfig.team = team;

    const obj = new GameObject(
      this.ctx,
      spriteConfig,
      objectConfig,
      gridCol,
      gridRow,
      this.gridManager
    );
    // Встановлюємо напрямок погляду одразу після створення
    obj.setLookDirectionByTeam();

    // Store starting position for reset between rounds
    obj.startingGridCol = gridCol;
    obj.startingGridRow = gridRow;

    // Store the unit type info for later serialization (використовуємо lookup таблицю)
    obj.unitType = objectType;
    const unitInfo = this.configLoader.getUnitInfo(objectType);
    obj.unitInfo = unitInfo
      ? { unitType: objectType, unitTier: unitInfo.tier, race: unitInfo.race }
      : null;

    this.objects.push(obj);

    // Auto-save to database after creating object
    if (this.currentRoomId) {
      this.saveObjects().catch((err) =>
        console.error("Failed to auto-save object:", err)
      );
    }

    return obj;
  }

  async createObjectFromRace(race, unitTier, unitType, gridCol, gridRow) {
    try {
      // Завантажуємо конфігурацію рас, якщо потрібно
      const response = await fetch("/game_configs/races.json");
      const racesConfig = await response.json();

      if (!racesConfig[race]) {
        console.error(`Race "${race}" not found in races config`);
        return null;
      }

      if (
        !racesConfig[race].units[unitTier] ||
        !racesConfig[race].units[unitTier][unitType]
      ) {
        console.error(
          `Unit "${unitType}" of tier "${unitTier}" not found in race "${race}"`
        );
        return null;
      }

      // Отримуємо конфігурацію об'єкта з races.json
      const objectConfig = racesConfig[race].units[unitTier][unitType];

      // Завантажуємо спрайт, якщо потрібно
      await this.spriteLoader.loadSprites(unitType);

      // Отримуємо конфігурацію спрайту
      const spriteConfig = this.configLoader.getConfig(unitType);

      if (!spriteConfig) {
        console.error(`Sprite config for "${unitType}" not found`);
        return null;
      }

      // Створюємо об'єкт
      const obj = new GameObject(
        this.ctx,
        spriteConfig,
        objectConfig,
        gridCol,
        gridRow,
        this.gridManager
      );
      obj.setLookDirectionByTeam(); // Встановлюємо напрямок погляду одразу після створення
      this.objects.push(obj);
      return obj;
    } catch (error) {
      console.error("Error creating object from race:", error);
      return null;
    }
  }

  async createMultiple(objectType, objectConfig, count, positions) {
    const createdObjects = [];
    for (let i = 0; i < count; i++) {
      const { col, row } = positions[i];
      const obj = await this.createObject(objectType, objectConfig, col, row);
      if (obj) createdObjects.push(obj);
    }
    return createdObjects;
  }

  // Інші методи залишаються без змін
  removeObject(object) {
    const index = this.objects.indexOf(object);
    if (index !== -1) {
      this.objects.splice(index, 1);
      // Update the grid to reflect that cells are no longer occupied by this object
      this.gridManager.updateGridObjects(this);

      // Auto-save to database after removing object
      if (this.currentRoomId) {
        this.saveObjects().catch((err) =>
          console.error("Failed to auto-save after removal:", err)
        );
      }
    }
  }

  updateAll(dt) {
    // Update ALL objects (player and enemy) for consistent game state
    // Sort ONLY by id for absolute determinism
    const allObjects = [...this.objects, ...this.enemyObjects];
    const sortedObjects = allObjects.sort((a, b) => a.id - b.id);

    for (const obj of sortedObjects) obj.update();

    // Update effects
    this.effectManager.updateAll(dt);
  }

  // Update particles separately (called from movement loop for sync with unit movement)
  updateParticles(dt) {
    const allObjects = [...this.objects, ...this.enemyObjects];
    // Sort for deterministic collision order
    const sortedObjects = allObjects.sort((a, b) => a.id - b.id);

    // Sort particles by ID for deterministic processing order
    // This is critical for determinism - particles must be processed in the same order on both clients
    this.particles.sort((a, b) => a.id - b.id);

    // Process particles in sorted order (forward iteration with separate removal list)
    const toRemove = [];
    for (const particle of this.particles) {
      particle.update(dt);
      particle.checkCollision(sortedObjects);
      if (particle.hasReachedTarget) {
        toRemove.push(particle);
      }
    }

    // Remove finished particles
    for (const particle of toRemove) {
      const idx = this.particles.indexOf(particle);
      if (idx !== -1) {
        this.particles.splice(idx, 1);
      }
    }
  }

  // Add a particle with a deterministic ID
  addParticle(particle) {
    particle.id = this.nextParticleId++;
    this.particles.push(particle);
    return particle;
  }

  renderAll() {
    // Об'єднуємо всі об'єкти та ефекти для сортування за Z
    const allRenderables = [
      ...this.objects,
      ...this.enemyObjects,
      ...this.effectManager.getAllEffects(),
    ];

    // Сортуємо за Z-координатою перед відображенням
    const sortedRenderables = allRenderables.sort((a, b) => a.z - b.z);

    // Рендеримо все в правильному порядку
    for (const obj of sortedRenderables) {
      obj.render();
    }

    // Particles рендеримо останніми (завжди зверху)
    for (const particle of this.particles) {
      particle.draw();
    }
  }

  // Set current room ID for synchronization
  setRoomId(roomId) {
    this.currentRoomId = roomId;
  }

  // Get current room ID from server based on user session
  async getCurrentRoomId() {
    try {
      const response = await fetch("../server/room.php", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          action: "get_current_room",
        }),
      });

      const result = await response.json();

      if (result.success) {
        return {
          roomId: result.room_id,
          isCreator: result.is_creator,
        };
      } else {
        console.error("Failed to get current room:", result.message);
        // сервер відповів, що кімнати немає (а не збій мережі чи сесії)
        this.noActiveRoom = result.success === false;
        return null;
      }
    } catch (error) {
      console.error("Error getting current room:", error);
      return null;
    }
  }

  // Initialize game - automatically detect room and load existing units
  async initializeGame(roomId = null) {
    // If no roomId provided, try to get it from server
    if (!roomId) {
      const roomInfo = await this.getCurrentRoomId();
      if (roomInfo) {
        roomId = roomInfo.roomId;
        this.isCreator = roomInfo.isCreator; // Зберігаємо статус creator/guest
        console.log(
          `Auto-detected room ID: ${roomId} (${
            roomInfo.isCreator ? "creator" : "guest"
          })`
        );
      } else {
        console.error("Could not determine current room ID");
        return false;
      }
    }

    this.setRoomId(roomId);

    // Load existing units from previous rounds
    const loadSuccess = await this.loadObjects();

    if (loadSuccess) {
      console.log(
        `Game initialized with ${this.objects.length} player units and ${this.enemyObjects.length} enemy units`
      );

      // Встановлюємо правильний напрямок погляду для всіх завантажених юнітів
      for (const unit of this.objects) {
        unit.setLookDirectionByTeam();
      }
      for (const unit of this.enemyObjects) {
        unit.setLookDirectionByTeam();
      }

      // Update grid with loaded objects
      this.updateGridWithAllObjects();

      return true;
    } else {
      console.log(
        "Game initialized with empty state (new game or load failed)"
      );
      this.objects = [];
      this.enemyObjects = [];
      return false;
    }
  }

  // Serialize objects to optimized format for database
  // Format: { unitType: [[col, row] or [col, row, groupId], ...], _groups: { groupId: {...} } }
  serializeObjectsForDB() {
    const grouped = {};
    const activeGroups = {};

    for (const obj of this.objects) {
      // викликані в бою (Демони Пітлорда) живуть лише до кінця бою
      if (obj.isSummoned) continue;
      const unitType = obj.unitType || obj.config?.objectType || "unknown";

      if (!grouped[unitType]) {
        grouped[unitType] = [];
      }

      // Зберігаємо координати: [col, row] або [col, row, groupId] якщо є група
      if (obj.groupId !== null && obj.groupId !== undefined) {
        grouped[unitType].push([obj.gridCol, obj.gridRow, obj.groupId]);

        // Зберігаємо параметри групи якщо ще не збережені
        const groupConfig = this.unitGroups[obj.groupId];

        if (!activeGroups[obj.groupId] && groupConfig) {
          // Конвертуємо в формат для БД (без units, moveTarget як масив)
          const groupData = {
            actionPriorities: groupConfig.actionPriorities || [
              "move",
              "attack",
            ],
          };

          // Конвертуємо moveTarget в масив якщо є
          if (groupConfig.moveTarget) {
            if (Array.isArray(groupConfig.moveTarget)) {
              groupData.moveTarget = groupConfig.moveTarget;
            } else if (groupConfig.moveTarget.col !== undefined) {
              groupData.moveTarget = [
                groupConfig.moveTarget.col,
                groupConfig.moveTarget.row,
              ];
            }
          }

          activeGroups[obj.groupId] = groupData;
        } else if (!groupConfig) {
          // Якщо групи немає в unitGroups, створюємо дефолтну
          activeGroups[obj.groupId] = {
            actionPriorities: ["move", "attack"],
          };
        }
      } else {
        grouped[unitType].push([obj.gridCol, obj.gridRow]);
      }
    }

    // Додаємо секцію груп якщо є активні групи
    if (Object.keys(activeGroups).length > 0) {
      grouped._groups = activeGroups;
    }

    // Покращення юнітів і герой гравця
    this.playerProgress.writeTo(grouped);

    return grouped;
  }

  // Save objects to server
  async saveObjects() {
    if (!this.currentRoomId) {
      console.error("No room ID set for object synchronization");
      return false;
    }

    try {
      const serializedObjects = this.serializeObjectsForDB();
      console.log("Saving objects to DB:", JSON.stringify(serializedObjects));

      const response = await fetch("../server/room.php", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          action: "save_objects",
          room_id: this.currentRoomId,
          objects: serializedObjects,
        }),
      });

      const result = await response.json();

      if (result.success) {
        console.log("Objects saved successfully");
        return true;
      } else {
        console.error("Failed to save objects:", result.error);
        return false;
      }
    } catch (error) {
      console.error("Error saving objects:", error);
      return false;
    }
  }

  // Load objects from server
  async loadObjects() {
    if (!this.currentRoomId) {
      console.error("No room ID set for object synchronization");
      return false;
    }

    try {
      const response = await fetch("../server/room.php", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          action: "load_objects",
          room_id: this.currentRoomId,
        }),
      });

      const result = await response.json();

      if (result.success) {
        await this.loadFromData(result.player_objects, result.enemy_objects);
        console.log(
          `Objects loaded successfully: ${this.objects.length} player, ${this.enemyObjects.length} enemy`
        );
        return true;
      } else {
        console.error("Failed to load objects:", result.error);
        return false;
      }
    } catch (error) {
      console.error("Error loading objects:", error);
      return false;
    }
  }

  /**
   * Створює юнітів обох гравців з даних БД (формат serializeObjectsForDB) у детермінованому
   * порядку: однакові id і команди в обох клієнтів. Використовує й тест розсинхрону.
   */
  async loadFromData(playerObjects, enemyObjects) {
    // Clear current objects
    this.objects = [];
    this.enemyObjects = [];
    this.unitGroups = {}; // Очищаємо групи
    this.particles = []; // Clear particles
    this.nextParticleId = 0; // Reset particle ID counter for determinism

    // CRITICAL: Reset ID counter for deterministic IDs
    resetObjectIdCounter();

    // Прокачка обох гравців (покращення, герой, закляття)
    this.playerProgress = ArmyProgress.fromSerialized(playerObjects);
    this.enemyProgress = ArmyProgress.fromSerialized(enemyObjects);

    // Extract and merge groups from both players
    const playerGroups = playerObjects?._groups || {};
    const enemyGroups = enemyObjects?._groups || {};

    // Зберігаємо групи з числовими ключами (без префіксу)
    for (const groupId in playerGroups) {
      this.unitGroups[groupId] = playerGroups[groupId];
    }
    for (const groupId in enemyGroups) {
      // Enemy groups з prefix 'e' для унікальності
      this.unitGroups[`e${groupId}`] = enemyGroups[groupId];
    }

    // Convert new grouped format to flat array for processing
    // Format: { unitType: [[col, row] or [col, row, groupId], ...], _groups: {...} }
    const flattenGroupedObjects = (groupedData, isPlayer) => {
      const flatArray = [];

      const progress = isPlayer ? this.playerProgress : this.enemyProgress;
      for (const storedType in groupedData) {
        // Пропускаємо службові секції (_groups, _unlocked, _hero)
        if (storedType.startsWith("_")) continue;
        // Старі збереження: покращений тип означав, що всі такі юніти 2 рівня
        // Перейменовані юніти: rider -> nomad (Кочівник), gnoll__2 -> gnoll_marauder
        let unitType = { rider: "nomad", gnoll__2: "gnoll_marauder" }[storedType] || storedType;
        if (progress.legacyUpgrades.includes(storedType)) {
          unitType = this.configLoader.getLevel2Key?.(storedType) || storedType;
        }

        const positions = groupedData[storedType];
        for (const pos of positions) {
          const objData = {
            unitType,
            gridCol: pos[0],
            gridRow: pos[1],
            _isPlayer: isPlayer,
          };

          // Якщо є третій елемент - це groupId (зберігаємо як є)
          if (pos.length >= 3 && pos[2] !== null) {
            // Player groups - числовий ID, enemy groups - з prefix 'e'
            objData.groupId = isPlayer ? pos[2] : `e${pos[2]}`;
          }

          flatArray.push(objData);
        }
      }
      return flatArray;
    };

    const allObjects = [
      ...flattenGroupedObjects(playerObjects || {}, true),
      ...flattenGroupedObjects(enemyObjects || {}, false),
    ];

    // Sort ALL objects by the same criteria for deterministic IDs
    const sortByPosition = (a, b) => {
      if (a.gridRow !== b.gridRow) return a.gridRow - b.gridRow;
      if (a.gridCol !== b.gridCol) return a.gridCol - b.gridCol;
      // Use unitType as final tiebreaker
      return (a.unitType || "").localeCompare(b.unitType || "");
    };

    allObjects.sort(sortByPosition);

    // Now create objects in global sorted order - IDs will be deterministic
    for (const objData of allObjects) {
      const targetArray = objData._isPlayer
        ? this.objects
        : this.enemyObjects;
      await this.createObjectFromSerializedData(objData, targetArray);
    }

    console.log(
      `Loaded ${this.objects.length} player objects and ${this.enemyObjects.length} enemy objects`
    );
    await this.preloadBattleSummons();
  }

  /** Базовий конфіг юніта з races.json за ключем (для 2 рівня - конфіг базового юніта) */
  baseConfigFor(unitType) {
    const info = this.configLoader.getUnitInfo(unitType);
    if (!info) return null;
    const races = this.configLoader.racesConfig;
    if (info.race === "war_machines") return races.war_machines?.[unitType] || null;
    return races[info.race]?.units?.[info.tier]?.[info.baseKey || unitType] || null;
  }

  /**
   * Спрайти істот, яких можуть викликати посеред бою (Демони Пітлорда), вантажимо заздалегідь:
   * у бою юніт створюється синхронно, без очікувань, однаково в обох гравців.
   */
  async preloadBattleSummons() {
    const types = new Set();
    for (const u of [...this.objects, ...this.enemyObjects]) {
      for (const p of u.perks || []) if (p.unit) types.add(p.unit);
    }
    // Виклик елементалів героєм
    for (const progress of [this.playerProgress, this.enemyProgress]) {
      for (const id of progress?.activeSpells?.() || []) {
        const unit = this.rules?.spells?.[id]?.unit;
        if (unit) types.add(unit);
      }
    }
    // Спрайти снарядів (bulletConfig.bulletSprite)
    const bullets = new Set();
    for (const u of [...this.objects, ...this.enemyObjects]) {
      if (u.bulletConfig?.bulletSprite) bullets.add(u.bulletConfig.bulletSprite);
    }
    for (const key of [...bullets].sort()) {
      if (!this.configLoader.getConfig(key)) await this.spriteLoader.loadSprites(key);
    }
    for (const type of [...types].sort()) {
      const base = this.baseConfigFor(type);
      if (!base) continue;
      for (const isPlayer of [true, false]) {
        await this.getSpriteConfigFor(type, this.resolveUnitConfig(type, base, isPlayer));
      }
    }
  }

  /**
   * Новий юніт посеред бою (виклик, підняття): синхронно, з id = найбільший + 1.
   * Такий юніт живе лише до кінця бою і в базу не зберігається (isSummoned).
   */
  spawnBattleUnit(unitType, team, gridCol, gridRow) {
    const base = this.baseConfigFor(unitType);
    if (!base) return null;
    const playerTeam = this.isCreator === true ? 1 : 2;
    const isPlayer = team === playerTeam;
    const cfg = this.resolveUnitConfig(unitType, base, isPlayer);
    const key = cfg.spriteKey && this.configLoader.getConfig(cfg.spriteKey) ? cfg.spriteKey : unitType;
    const spriteConfig = this.configLoader.getConfig(key);
    if (!spriteConfig) return null;
    cfg.team = team;
    const obj = new GameObject(this.ctx, spriteConfig, cfg, gridCol, gridRow, this.gridManager);
    let maxId = -1;
    for (const u of [...this.objects, ...this.enemyObjects]) maxId = Math.max(maxId, u.id);
    obj.id = maxId + 1;
    obj.team = team;
    obj.isSummoned = true;
    obj.startingGridCol = gridCol;
    obj.startingGridRow = gridRow;
    obj.unitType = unitType;
    const info = this.configLoader.getUnitInfo(unitType);
    obj.unitInfo = { unitType, unitTier: info?.tier, race: info?.race };
    obj.setLookDirectionByTeam();
    (isPlayer ? this.objects : this.enemyObjects).push(obj);
    this.updateGridWithAllObjects();
    return obj;
  }

  // Create object from serialized data using races config and lookup table
  async createObjectFromSerializedData(objData, targetArray) {
    try {
      const racesConfig = this.configLoader.racesConfig;

      // Отримуємо race/tier з lookup таблиці по unitType (O(1))
      const unitInfo = this.configLoader.getUnitInfo(objData.unitType);

      if (!unitInfo) {
        console.error(
          `Unit type "${objData.unitType}" not found in lookup table`
        );
        return null;
      }

      const { race, tier } = unitInfo;
      // для юніта 2 рівня конфіг береться з базового юніта
      const configKey = unitInfo.baseKey || objData.unitType;
      let unitConfig;

      // Handle war_machines separately (they have different structure)
      if (race === "war_machines") {
        if (
          !racesConfig.war_machines ||
          !racesConfig.war_machines[objData.unitType]
        ) {
          console.error(
            `War machine "${objData.unitType}" not found in config`
          );
          return null;
        }
        unitConfig = racesConfig.war_machines[objData.unitType];
      } else {
        // Regular race units
        if (!racesConfig || !racesConfig[race]) {
          console.error(`Race "${race}" not found in config`);
          return null;
        }

        const raceConfig = racesConfig[race];
        if (!raceConfig.units[tier] || !raceConfig.units[tier][configKey]) {
          console.error(
            `Unit "${objData.unitType}" of tier "${tier}" not found in race "${race}"`
          );
          return null;
        }

        // Get unit configuration
        unitConfig = raceConfig.units[tier][configKey];
      }

      // Рівень юніта і бонуси героя його власника
      unitConfig = this.resolveUnitConfig(
        objData.unitType,
        unitConfig,
        targetArray === this.objects
      );

      // Load sprite if needed (окремий спрайт 2 рівня, якщо є)
      const spriteConfig = await this.getSpriteConfigFor(
        objData.unitType,
        unitConfig
      );
      if (!spriteConfig) {
        console.error(`Sprite config for "${objData.unitType}" not found`);
        return null;
      }

      // Визначаємо команду згідно з роллю
      let team;
      if (this.isCreator === true) {
        // creator: objects=1, enemyObjects=2
        team = targetArray === this.objects ? 1 : 2;
      } else {
        // guest: objects=2, enemyObjects=1
        team = targetArray === this.objects ? 2 : 1;
      }

      // Create GameObject
      const obj = new GameObject(
        this.ctx,
        spriteConfig,
        unitConfig,
        objData.gridCol,
        objData.gridRow,
        this.gridManager
      );

      // Set team (1 for player objects, 2 for enemy objects)
      obj.team = team;

      // Store starting position = current position (на початку раунду вони рівні)
      obj.startingGridCol = objData.gridCol;
      obj.startingGridRow = objData.gridRow;

      // Store unit type info for future serialization
      obj.unitType = objData.unitType;
      obj.unitInfo = {
        unitType: objData.unitType,
        unitTier: tier,
        race: race,
      };

      // Застосовуємо параметри групи якщо юніт в групі
      if (objData.groupId) {
        obj.groupId = objData.groupId;
        const groupConfig = this.unitGroups[objData.groupId];

        if (groupConfig) {
          // Встановлюємо кастомні actionPriorities якщо є
          if (groupConfig.actionPriorities) {
            // Копіюємо пріоритети
            const priorities = [...groupConfig.actionPriorities];

            // Якщо юніт має teleport в availableActions і перший пріоритет це "move",
            // замінюємо на "teleport" (для телепортуючих юнітів як дияволи)
            if (
              obj.availableActions &&
              obj.availableActions.includes("teleport")
            ) {
              const moveIndex = priorities.indexOf("move");
              if (moveIndex !== -1) {
                priorities[moveIndex] = "teleport";
              }
            }

            obj.actionPriorities = priorities;
          }

          // Встановлюємо moveTarget групи якщо є
          if (groupConfig.moveTarget) {
            obj.groupMoveTarget = {
              col: groupConfig.moveTarget[0],
              row: groupConfig.moveTarget[1],
            };
            // Також встановлюємо як основний moveTarget для руху
            obj.moveTarget = {
              col: groupConfig.moveTarget[0],
              row: groupConfig.moveTarget[1],
            };
          }
        }
      }

      // Health comes from unit config, no need to restore from DB
      // obj.health and obj.maxHealth are already set from unitConfig

      // Set correct lookDirection based on team
      obj.setLookDirectionByTeam();

      targetArray.push(obj);
      return obj;
    } catch (error) {
      console.error("Error creating object from serialized data:", error);
      return null;
    }
  }

  // Synchronize objects after turn (save current state, then load full state for both players)
  async synchronizeAfterTurn() {
    console.log(`Saving ${this.objects.length} player units...`);

    const saveSuccess = await this.saveObjects();
    if (saveSuccess) {
      // Load complete state from database to ensure perfect synchronization
      const loadSuccess = await this.loadObjects();
      if (loadSuccess) {
        console.log(
          `Full synchronization complete. Player units: ${this.objects.length}, Enemy units: ${this.enemyObjects.length}`
        );

        // Update grid with all objects
        this.updateGridWithAllObjects();

        return true;
      }
    }
    return false;
  }

  // Full synchronization (used for testing or manual sync)
  async fullSynchronizeObjects() {
    const saveSuccess = await this.saveObjects();
    if (saveSuccess) {
      return await this.loadObjects();
    }
    return false;
  }

  // Update grid with both player and enemy objects
  updateGridWithAllObjects() {
    // Create temporary object manager with all objects
    const tempObjectManager = {
      objects: [...this.objects, ...this.enemyObjects],
    };

    this.gridManager.updateGridObjects(tempObjectManager);
  }
}
