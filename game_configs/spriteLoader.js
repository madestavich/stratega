export class SpriteLoader {
  constructor(configLoader) {
    this.configLoader = configLoader;
    this.loadedSprites = new Set();
    this.spriteConfigMap = {
      //! necropolis
      skeleton: "/game_configs/units/skeleton.json",
      black_knight: "/game_configs/units/black_knight.json",
      bone_dragon: "/game_configs/units/bone_dragon.json",
      lich: "/game_configs/units/lich.json",
      vampire: "/game_configs/units/vampire.json",
      walking_dead: "/game_configs/units/walking_dead.json",
      wight: "/game_configs/units/wight.json",
      //! castle
      pikeman: "/game_configs/units/pikeman.json",
      archer: "/game_configs/units/archer.json",
      swordsman: "/game_configs/units/swordsman.json",
      zealot: "/game_configs/units/zealot.json",
      angel: "/game_configs/units/angel.json",
      cavalier: "/game_configs/units/cavalier.json",
      griffin: "/game_configs/units/griffin.json",
      halberdier: "/game_configs/units/halberdier.json",
      marksman: "/game_configs/units/marksman.json",
      crusader: "/game_configs/units/crusader.json",
      monk: "/game_configs/units/monk.json",
      champion: "/game_configs/units/champion.json",
      royal_griffin: "/game_configs/units/royal_griffin.json",
      archangel: "/game_configs/units/archangel.json",
      //! rampart
      centaur: "/game_configs/units/centaur.json",
      dwarf: "/game_configs/units/dwarf.json",
      pegasus: "/game_configs/units/pegasus.json",
      wood_elf: "/game_configs/units/wood_elf.json",
      green_dragon: "/game_configs/units/green_dragon.json",
      unicorn: "/game_configs/units/unicorn.json",
      dendroid_guard: "/game_configs/units/dendroid_guard.json",
      //! neutral
      nomad: "/game_configs/units/nomad.json",
      //! conflux
      psychic_elemental: "/game_configs/units/psychic_elemental.json",
      fire_elemental: "/game_configs/units/fire_elemental.json",
      pixie: "/game_configs/units/pixie.json",
      air_elemental: "/game_configs/units/air_elemental.json",
      earth_elemental: "/game_configs/units/earth_elemental.json",
      firebird: "/game_configs/units/firebird.json",
      water_elemental: "/game_configs/units/water_elemental.json",
      //!dungeon
      beholder: "/game_configs/units/beholder.json",
      harpy: "/game_configs/units/harpy.json",
      manticore: "/game_configs/units/manticore.json",
      medusa: "/game_configs/units/medusa.json",
      minotaur: "/game_configs/units/minotaur.json",
      troglodyte: "/game_configs/units/troglodyte.json",
      red_dragon: "/game_configs/units/red_dragon.json",
      //! cove
      // seaman: "/game_configs/units/seaman.json",
      //! fortress
      gnoll: "/game_configs/units/gnoll.json",
      gnoll_marauder: "/game_configs/units/gnoll_marauder.json",
      basilisk: "/game_configs/units/basilisk.json",
      lizardman: "/game_configs/units/lizardman.json",
      serpent_fly: "/game_configs/units/serpent_fly.json",
      gorgon: "/game_configs/units/gorgon.json",
      wyvern: "/game_configs/units/wyvern.json",
      hydra: "/game_configs/units/hydra.json",

      //! inferno
      demon: "/game_configs/units/demon.json",
      devil: "/game_configs/units/devil.json",
      gog: "/game_configs/units/gog.json",
      efreeti: "/game_configs/units/efreeti.json",
      pit_fiend: "/game_configs/units/pit_fiend.json",
      imp: "/game_configs/units/imp.json",
      hell_hound: "/game_configs/units/hell_hound.json",

      //! war machines
      first_aid_tent: "/game_configs/units/first_aid_tent.json",
      ammo_cart: "/game_configs/units/ammo_cart.json",
      ballista: "/game_configs/units/ballista.json",
      catapult: "/game_configs/units/catapult.json",

      //! effects
      healing: "/game_configs/effects/healing.json",
      huge_explosion: "/game_configs/effects/huge_explosion.json",
      death_cloud: "/game_configs/effects/death_cloud.json",
    };
  }

  /**
   * Шлях до JSON конфігу спрайта.
   * Явна реєстрація в spriteConfigMap більше не обов'язкова:
   * якщо ключа немає, береться /game_configs/units/<key>.json.
   * Ключі *_icon пропускаються: іконка береться з анімації "icon" самого юніта.
   * Герої в бою: hero_<клас> → /game_configs/hero_sprites/<клас>.json.
   */
  resolveConfigPath(key) {
    if (this.spriteConfigMap[key]) return this.spriteConfigMap[key];
    if (key.endsWith("_icon")) return null;
    if (key.startsWith("hero_")) return `/game_configs/hero_sprites/${key.slice(5)}.json`;
    if (key.startsWith("spell_")) return `/game_configs/effects/${key}.json`;
    return `/game_configs/units/${key}.json`;
  }

  /**
   * Завантажує необхідні спрайти для гри
   * @param {Array|String} spriteKeys - Ключі спрайтів для завантаження
   * @returns {Promise} - Promise, який резолвиться після завантаження всіх спрайтів
   */
  async loadSprites(spriteKeys) {
    if (!spriteKeys) return;

    // Якщо передано один ключ як рядок, перетворюємо його на масив
    if (typeof spriteKeys === "string") {
      spriteKeys = [spriteKeys];
    }

    // Фільтруємо тільки ті спрайти, які ще не завантажені
    const spritesToLoad = spriteKeys.filter(
      (key) => !this.loadedSprites.has(key)
    );

    if (spritesToLoad.length === 0) return;

    // Створюємо об'єкт конфігурації для завантаження
    const configList = {};
    spritesToLoad.forEach((key) => {
      const path = this.resolveConfigPath(key);
      if (path) configList[key] = path;
    });

    // Завантажуємо спрайти через configLoader
    await this.configLoader.load(configList);

    // Додаємо завантажені спрайти до списку
    spritesToLoad.forEach((key) => this.loadedSprites.add(key));
  }

  /**
   * Завантажує спрайти для конкретної раси
   * @param {String} race - Назва раси
   * @returns {Promise} - Promise, який резолвиться після завантаження всіх спрайтів раси
   */
  async loadRaceSprites(race) {
    try {
      // Завантажуємо конфігурацію рас, якщо потрібно
      const response = await fetch("/game_configs/races.json");
      const racesConfig = await response.json();

      // Якщо раса "all", завантажуємо спрайти всіх юнітів усіх рас (з прокачками)
      if (race === "all") {
        const allSpriteKeys = new Set(Object.keys(this.spriteConfigMap));
        const addUnits = (units) =>
          Object.entries(units).forEach(([key, unit]) => {
            allSpriteKeys.add(key);
            if (unit.upgrade?.spriteKey) allSpriteKeys.add(unit.upgrade.spriteKey);
          });
        Object.entries(racesConfig).forEach(([name, raceData]) => {
          if (name === "war_machines") addUnits(raceData);
          else Object.values(raceData.units || {}).forEach(addUnits);
        });
        await this.loadSprites([...allSpriteKeys]);
        return;
      }

      if (!racesConfig[race]) {
        console.warn(`Race "${race}" not found in races config`);
        return;
      }

      // Збираємо всі типи юнітів для цієї раси
      const unitTypes = [];
      const tiers = ["tier_one", "tier_two", "tier_three", "tier_four"];

      tiers.forEach((tier) => {
        if (racesConfig[race].units[tier]) {
          unitTypes.push(...Object.keys(racesConfig[race].units[tier]));
        }
      });

      // Завантажуємо спрайти для всіх юнітів
      await this.loadSprites(unitTypes);
    } catch (error) {
      console.error("Error loading race sprites:", error);
    }
  }
}
