# AGENT.md - Stratega Game Project

## Project Overview

Stratega - це багатокористувацька тактична гра у стилі Heroes of Might and Magic, розроблена на JavaScript/PHP. Гра включає систему аутентифікації, управління кімнатами, розстановку юнітів, покрокові бої та систему раундів з таймерами.

## Build/Test Commands

```bash
# Development server deployment (Node.js required for deploy script)
npm run deploy  # Deploys to cPanel hosting via git

# No formal build system - vanilla HTML/JS/PHP project
# Files are served directly from web server
```

## Architecture

- **Frontend**: Vanilla HTML/CSS/JS з модульною ES6 структурою
- **Backend**: PHP з MySQL базою даних для аутентифікації та ігрової логіки
- **Database**: MySQL (`herostri_db`) з таблицями користувачів та ігрових кімнат
- **Game Engine**: Canvas-базований з ES6 модулями через централізований `import.js`
- **Real-time Sync**: HTTP polling для синхронізації стану між гравцями
- **Deployment**: cPanel hosting з git hooks для автоматичного деплою

## Project Structure

```
/                           # Головна сторінка з аутентифікацією та списком кімнат
├── index.html             # Головна сторінка з логіном/реєстрацією
├── script.js              # Логіка аутентифікації та управління кімнатами
├── style.css              # Стилі головної сторінки
├── import.js              # Централізований експорт всіх ES6 модулів
├── deploy.js              # Скрипт автоматичного деплою
├── package.json           # Node.js конфігурація для деплою
├── .cpanel.yml            # Конфігурація cPanel deployment

/game/                     # Основний ігровий інтерфейс
├── game.html              # Ігрова сторінка з canvas та UI
├── gameManager.js         # Основний ігровий менеджер (цикл гри, раунди, таймери)
├── player.js              # Клас гравця з характеристиками
└── style.css              # Стилі ігрового інтерфейсу

/server/                   # Backend API
├── room.php               # API для управління кімнатами та ігровою логікою
└── auth/                  # Система аутентифікації
    ├── config.php         # Конфігурація бази даних
    ├── example.config.php # Приклад конфігурації
    ├── register.php       # Реєстрація користувачів
    ├── login.php          # Вхід користувачів
    ├── logout.php         # Вихід користувачів
    └── check_login.php    # Перевірка статусу авторизації

/game_objects/             # Ігрові об'єкти та менеджери
├── gameObject.js          # Базовий клас ігрових об'єктів (юнітів)
├── objectManager.js       # Менеджер всіх ігрових об'єктів
├── actionManager.js       # Менеджер дій (атак, переміщень)
├── animator.js            # Система анімацій для спрайтів
├── renderer.js            # Система рендерингу об'єктів на canvas
├── particle.js            # Система частинок для ефектів
└── actions/               # Конкретні дії
    ├── moveAction.js      # Логіка переміщення юнітів
    └── attackAction.js    # Логіка атак юнітів

/game_map/                 # Система карти та навігації
├── gridManager.js         # Управління ігровою сіткою
├── mapRender.js           # Рендеринг фонової карти
└── pathfinder.js          # Пошук шляху з уникненням перешкод

/input/                    # Система введення
├── inputManager.js        # Обробка кліків миші та клавіатури
└── interfaceManager.js    # Управління ігровим інтерфейсом

/lobby/                    # Лобі для вибору кімнат
├── lobby.html             # Сторінка лобі
├── lobby.js               # Логіка лобі
└── lobby.css              # Стилі лобі

/game_configs/             # Конфігурації гри
├── configLoader.js        # Завантажувач конфігурацій
├── spriteLoader.js        # Завантажувач спрайтів
├── races.json             # Конфігурація рас та юнітів
└── units/                 # JSON файли з анімаціями юнітів
    ├── archer.json        # Конфігурація лучника
    ├── firebird.json      # Конфігурація жар-птиці
    ├── vampire.json       # Конфігурація вампіра
    └── [... інші юніти]   # Конфігурації всіх юнітів

/redactor/                 # Інструменти розробки
├── redactor.html          # Редактор анімацій спрайтів
├── redactor.js            # Логіка редактора анімацій
├── unit_stats_redactor.html  # Редактор характеристик юнітів
└── unit_stats_redactor.js    # Логіка редактора характеристик

/sprites/                  # Спрайти юнітів (PNG файли)
/textures/                 # Текстури інтерфейсу
/background/maps/          # Фонові карти
└── icons/                 # Іконки інтерфейсу
```

## Key Features

- **Multiplayer Rooms**: Створення публічних/приватних кімнат з паролями
- **Unit Placement**: Покроковий етап розстановки юнітів з таймером
- **Turn-based Combat**: Автоматизовані бої з анімаціями та ефектами
- **Race System**: Різні раси з унікальними юнітами (Castle, Conflux, Dungeon, Necropolis, Rampart)
- **Real-time Sync**: Синхронізація стану гри між гравцями через HTTP polling
- **Animation System**: Повноцінна система анімацій з спрайтами та частинками
- **Grid-based Movement**: Сітчаста система з прямими шляхами та уникненням перешкод
- **Debug Mode**: Візуалізація сітки та шляхів (клавіша `)

## Database Schema

Повна схема для нової бази: `server/schema.sql` (імпорт у phpMyAdmin, вкладка «Імпорт»). Нижче короткий огляд.

```sql
-- Основні таблиці
users (
  id INT PRIMARY KEY AUTO_INCREMENT,
  username VARCHAR(255),
  password_hash VARCHAR(255),
  created_at DATETIME
)

game_rooms (
  id INT PRIMARY KEY AUTO_INCREMENT,
  creator_id INT,
  second_player_id INT,
  created_at DATETIME,
  current_round INT DEFAULT 0,
  room_type VARCHAR(10) DEFAULT 'public',
  password VARCHAR(255),
  game_status VARCHAR(20) DEFAULT 'waiting',
  winner_id INT,
  round_state VARCHAR(20),
  round_time INT,
  round_start_time DATETIME,
  player1_objects TEXT,
  player2_objects TEXT,
  player1_ready TINYINT(1) DEFAULT 0,
  player2_ready TINYINT(1) DEFAULT 0,
  player1_money INT,
  player2_money INT,
  player1_unit_limit INT DEFAULT 0,
  player2_unit_limit INT DEFAULT 0,
  max_unit_limit INT,
  round_income INT,
  game_mode VARCHAR(20),
  host_ready TINYINT(1) DEFAULT 0,
  guest_ready TINYINT(1) DEFAULT 0,
  battle_started TINYINT(1) DEFAULT 0,
  player1_in_battle TINYINT(1) DEFAULT 0,
  player2_in_battle TINYINT(1) DEFAULT 0
)
```

## Game Flow

1. **Authentication**: Реєстрація/логін через PHP сесії
2. **Room Creation**: Створення або приєднання до ігрової кімнати
3. **Unit Placement**: Розстановка юнітів за 30-45 секунд з таймером
4. **Battle Phase**: Автоматичний бій до знищення всіх юнітів однієї сторони
5. **Round Completion**: Підрахунок переможця та переход до нового раунду

## Code Style

- **Language**: Українська для UI тексту, англійська для коду
- **Modules**: ES6 imports/exports через централізований `import.js`
- **Naming**: camelCase для змінних/функцій, PascalCase для класів
- **Error Handling**: Try-catch для API викликів з user-friendly alerts
- **PHP**: Стандартний PHP з prepared statements для запитів до БД
- **Comments**: Українські коментарі для бізнес-логіки, англійські для технічних деталей

## Development Tools

- **Animation Editor**: `redactor/redactor.html` - візуальний редактор анімацій спрайтів: фракція → список юнітів (з races.json, під базовим юнітом його спрайт 2 рівня `upgrade.spriteKey`), клік відкриває конфіг, Save Config пише прямо в `/game_configs/units/<key>.json`
- **Animation Gallery**: `redactor/animation_gallery.html` - перевірка якості анімацій: фракція → усі її юніти (з 2 рівнем) на одній сторінці грають одну обрану анімацію одночасно (12 FPS, як у грі); під юнітом видно, якщо анімація запасна або її немає
- **Stats Editor**: `redactor/unit_stats_redactor.html` - редактор характеристик юнітів
- **Desync Test**: `debug/desync_test.html` - ганяє випадкові бої (армії, герої, групи за сідом), поки не знайде розсинхрон: кожен бій рахується двічі, як у творця кімнати й гостя, з різним FPS і різною паузою перед боєм, стан порівнюється після кожного тіку. Крок бою спільний з грою - `game/battleSimulation.js` (`advanceSimulation`); усе, що впливає на бій, має рахуватися в тіках, не від реального часу
- **Debug Mode**: Клавіша ` для включення режиму налагодження з візуалізацією сітки
- **Auto-deployment**: `deploy.js` script для автоматичного деплою на cPanel

## Unit Connection System (Підключення нових юнітів)

Для додавання нового юніта в гру потрібно 2 кроки (третій - за бажанням):

**Редагування:** відкрийте `redactor/redactor.html`, оберіть фракцію і юніта (або його ▲ 2 рівень) -
конфіг відкриється з `/game_configs/units/`. Після правок Save Config записує файл на місце
(при першому збереженні браузер попросить обрати папку `game_configs/units`; без File System Access API
файл завантажується). Новий юніт: Upload Spritesheet → Add, розмітити анімації, Save Config,
покласти JSON у `/game_configs/units/`, а PNG - у `/sprites/`.

### 1. Створити конфігурацію анімацій (`/game_configs/units/unit_name.json`)

Файл містить структуру анімацій спрайта:

```json
{
  "unit_name": {
    "name": "unit_name",
    "sourceImage": {
      "link": "../sprites/unit_name.png",
      "width": 730,
      "height": 895
    },
    "animations": {
      "idle": { "name": "idle", "frames": [...] },
      "move": { "name": "move", "frames": [...] },
      "attack": { "name": "attack", "frames": [...] },
      "range_attack": { "name": "range_attack", "frames": [...] },  // Для ranged units
      "death": { "name": "death", "frames": [...] },
      "bullet": { "name": "bullet", "frames": [...] },  // Для ranged units
      "icon": { "name": "icon", "frames": [...] }
    }
  }
}
```

**Структура frame:**

- `x, y` - координати на спрайт-шиті
- `width, height` - розміри фрейму
- `frameCenter` - точка "ніг" юніта у кадрі; якщо не вказана, береться низ по центру

**Яких анімацій вистачає:** обов'язкова лише одна будь-яка. Решта підставляються самі:
`idle` ← `move`/`attack`, `move` ← `idle`, `attack` ← `idle`, `range_attack` ← `attack`/`idle`,
`icon` ← `idle`. Нова анімація `hit` (необов'язкова) грає один раз, коли юніт отримує удар,
і повертає в `idle`. Якщо немає `death`, мертвий юніт малюється напівпрозорим.
Якщо JSON взагалі не знайдено, гра малює заглушку-щит з ініціалами юніта і пише в консоль,
чого не вистачає, тож гра не падає.

**Інструменти:**

- Використовуйте `redactor/redactor.html` для візуального створення анімацій
- Спрайт PNG має бути в `/sprites/unit_name.png`

### 2. Додати параметри юніта в races.json (`/game_configs/races.json`)

Вказати расу, тір та характеристики:

```json
"fortress": {
  "units": {
    "tier_one": {
      "gnoll_marauder": {
        "gridWidth": 1,              // Ширина на сітці
        "gridHeight": 1,             // Висота на сітці
        "objectType": "gnoll_marauder",
        "actionPriorities": ["attack", "move"],
        "moveSpeed": 14,             // Швидкість руху
        "availableActions": ["move", "attack"],
        "attackDamage": 18,          // Шкода атаки
        "attackSpeed": 1.1,          // Швидкість атаки
        "health": 60,                // Здоров'я
        "cost": 95,                  // Вартість юніта
        "isRanged": false            // Опціонально: дистанційна атака
      }
    }
  }
}
```

**Параметри для ranged units:**

```json
"isRanged": true,
"maxShots": 10,
"minRangeDistance": 6,
"maxRangeDistance": 25,
"bulletConfig": {
  "bulletType": "bullet",
  "moveSpeed": 40,
  "bulletDamage": 25
}
```

**Інструменти:**

- Використовуйте `redactor/unit_stats_redactor.html` для редагування характеристик

### 3. (Необов'язково) Зареєструвати спрайт у spriteLoader.js (`/game_configs/spriteLoader.js`)

Тепер це потрібно лише якщо JSON лежить не в `/game_configs/units/<objectType>.json`:
за замовчуванням гра шукає саме там. Щоб вказати інший шлях, додайте маппінг у `spriteConfigMap`:

```javascript
this.spriteConfigMap = {
  // ... інші юніти
  //! fortress
  gnoll: "/game_configs/units/gnoll.json",
  gnoll_marauder: "/game_configs/units/gnoll_marauder.json",
  basilisk: "/game_configs/units/basilisk.json",
};
```

**Важливо:** Ключ у spriteConfigMap має збігатися з `objectType` у races.json

### Повний чеклист для нового юніта:

- [ ] PNG спрайт у `/sprites/unit_name.png`
- [ ] JSON анімацій у `/game_configs/units/unit_name.json`
- [ ] Параметри у `/game_configs/races.json` (правильна раса + тір)
- [ ] (Необов'язково) Реєстрація у `/game_configs/spriteLoader.js`
- [ ] Перевірка: `objectType` однаковий у всіх місцях

### Приклад: Додавання gnoll_marauder

```javascript
// 1. Створено game_configs/units/gnoll_marauder.json з анімаціями
// 2. Додано в races.json:
"fortress": {
  "units": {
    "tier_one": {
      "gnoll_marauder": { /* параметри */ }
    }
  }
}
// 3. Зареєстровано в spriteLoader.js:
gnoll_marauder: "/game_configs/units/gnoll_marauder.json"
```

## Прокачка: юніти 2 рівня, герої, магія (за концепцією Heroes 3)

Правила взято з довідника `docs/heroes3`. Усе налаштовується в JSON.

### Юніти 2 рівня (`/game_configs/progression.json` → `unitUpgrade`)

- 2 рівень є лише в юнітів з блоком `upgrade` (покращена істота зі своїм спрайтом `spriteKey`).
- У списку юнітів поруч з базовою іконкою стоїть іконка 2 рівня з замком і ціною.
  Відкривається один раз за плату (`unlockCost`, типово 1 × ціна юніта 2 рівня: за 2 × самогра ботів показала, що 2 рівень майже не беруть).
  Після відкриття можна ставити і 1, і 2 рівень.
- Юніти 1 рівня, що вже стоять на полі, після відкриття лишаються 1 рівня; їх покращують між раундами
  за різницю цін (ціна 2 рівня − ціна 1 рівня). Вибір на полі: клік - один, рамка - кілька, подвійний клік -
  усі цього типу, Ctrl + клік - додати або прибрати. Над футером з'являється панель вибраних (`#selection-panel`)
  з кнопками "вибраних" і "усіх на полі"; кнопка `↑N` на іконці 2 рівня покращує всіх цього типу.
  Якщо золота на всіх бракує, покращується стільки, на скільки вистачає (це видно на кнопці).
- Режим розстановки (`interfaceManager.selectedUnitKey`, єдине джерело) знімають правий клік по полю, Esc,
  повторний клік по іконці або порожнє місце меню; на старті бою він знімається сам.
- Характеристики юнітів 1 і 2 рівня взято з таблиць `docs/heroes3/creatures.md` з єдиним масштабом:
  здоров'я = HP × 4,5, шкода = середня шкода × 4,8 (подвійна атака ×1,8), швидкість = швидкість × 2,5,
  ціна = ціна в золоті × 0,85, постріли = постріли × 10/12. Стрілець у ближньому бою б'є вдвічі слабше
  (крім «без штрафу»). Темп атаки (`attackSpeed`), розміри й особливі дії лишилися ігровими.
  2 рівень - блок `upgrade.stats` з характеристиками покращеної істоти і `upgrade.cost`.
- Кожен юніт має `attack` і `defense` з довідника. Шкода рахується як у Heroes 3: +5% за кожне
  очко атаки понад захист цілі (до +300%), −2,5% за очко захисту понад атаку (до −70%);
  атака й захист героя додаються до кожного його юніта (`game_objects/combat.js`).
- Юніт 2 рівня зберігається під власним ключем (ключ спрайта, напр. `halberdier`;
  якщо такий ключ уже зайнятий окремим юнітом - `<база>__2`, напр. `gnoll__2`).

```json
"archer": {
  "...": "...",
  "upgrade": {
    "name": "Marksman",
    "spriteKey": "marksman",
    "cost": 130,
    "unlockCost": 260,
    "stats": { "health": 45, "attack": 6, "defense": 3, "moveSpeed": 15, "bulletDamage": 21.6, "attackDamage": 10.8, "maxShots": 20 }
  }
}
```

### Герої (`/game_configs/heroes.json`, `/game_configs/skills.json`)

- `classes` - 18 класів з довідника: стартові первинні навички, шанс росту на рівнях 2-9 і 10+,
  вага вторинних навичок. `heroes` - власні герої гри, по три на клас (6 на місто): один зі
  спеціальністю на навичку, закляття чи золото, двоє - на істоту свого міста; гравець бачить
  героїв свого міста (раса `all` - усіх).
- Первинні навички: атака й захист додаються до атаки й захисту кожного юніта, сила магії -
  шкода й тривалість заклять, знання - мана (10 за очко).
- Досвід = здоров'я знищених ворожих юнітів; таблиця рівнів як у Heroes 3 (`hero.levelXp`).
  На новому рівні +1 до первинної навички (за шансами класу) і вибір з двох вторинних навичок
  (покращення наявної або нова), до 8 навичок, рівні Basic/Advanced/Expert.
- Вторинні навички: Напад, Стрільба, Бронювання, Опір, Мудрість, Інтелект, Чаклунство,
  магія Повітря/Землі/Вогню/Води, Маєтки, Навчання.
- Спеціальність (`specialty.type`): `skill` (+5% до бонусу навички за рівень героя),
  `spell` (+3% до сили закляття за рівень), `gold` (+% до доходу за раунд),
  `creature` (як у Heroes 3: юніт `unit` 1 і 2 рівня отримує +1 до швидкості, тобто +2,5 `moveSpeed`,
  і +5% до власних атаки й захисту за кожні `step` рівнів героя з округленням вгору; `step` - рівень
  істоти в Heroes 3; відсоток і швидкість - `progression.json` → `hero.creatureSpecialty`).
- Портрет героя - `portrait` у `heroes.json` (`/sprites/heroes/portraits/<id>.png`), видно в панелі героя
  і в списку найму.
- Спрайт у бою - один на клас, як у Heroes 3: `/game_configs/hero_sprites/<клас>.json` +
  `/sprites/heroes/<клас>.png` (ключ спрайта `hero_<клас>`). Анімації: `idle`, `cast` (грає при касті
  й повертається в idle), `victory`, `defeat`. Герой стоїть у верхньому куті поля на межі неба
  (лівий дивиться праворуч, правий - дзеркально), над ним ім'я й мана.

### Магія (`/game_configs/spells.json`)

- 40 бойових заклять чотирьох шкіл (Air, Earth, Fire, Water) і рівнів 1-5 з довідника.
  Рівні 1-2 доступні одразу, 3/4/5 - з Мудрістю Basic/Advanced/Expert. Вивчаються за золото
  (`magic.learnCostByLevel`).
- Навичка школи здешевлює закляття (`mana: [без навички, з навичкою]`) і на Advanced/Expert
  посилює ефект (`base`, `stats`, `target` - масиви [Basic, Advanced, Expert]; на Expert
  чари діють на всіх).
- Шкода = (`base` + `perPower` × сила) × `magic.spellDamageScale` × Чаклунство; тривалість чар -
  1 раунд (`magic.roundSeconds`) за очко сили. Атака/захист/швидкість у закляттях переведено
  в множники: +1 атаки = +5% шкоди, +1 захисту = −2,5% отриманої шкоди, +1 швидкості ≈ +1/7 руху.
- Типи: `damage`, `heal`, `buff`, `debuff`, `dispel`, `resurrect`, `clone`, `summon`; цілі: `enemy`, `ally`,
  `enemyArea` (`radius` - від центру одного юніта до тіла іншого), `allEnemies`, `allAllies`, `woundedAlly`, `allWoundedAllies`,
  `allNonUndead` і `allUnits` (обидві сторони, `friendlyFire`: каст лише коли ворог втратить більше, ніж свої),
  `deadAlly` (`undeadOnly` - Підняття мертвих), `cloneAlly` (`maxTier`), `summon` (`unit`, раз за бій, одна стихія),
  `dispelAlly` / `dispelAny` / `dispelAll`.
- Стани від чар у `stats` (не множники): `fireShield` (%), `frenzy` (частка захисту в атаку), `slayer` (рівень 1-3),
  `antiMagic` (макс. рівень заклять), `mirror` (скільки заклять відбити), `blind` (стоїть, удар знімає),
  `berserk` (б'є найближчого, свого чи чужого, до першої атаки), `noShoot` (стрілець іде врукопаш).
  `mind: true` - закляття розуму: нежить, елементалі, неживі й `mindImmune` не піддаються.
  `durationRounds` - фіксована тривалість у раундах замість «1 раунд за силу».
- Виклик: кількість юнітів = (`perPower` × сила) / `magic.summonCreaturesPerUnit` (5), не більше `magic.summonMaxUnits` (5).
  Викликані й двійники живуть до кінця бою (двійник - до кінця чар), у базу не пишуться (`isSummoned`).
- `effectFallback` - спрайт, який грає, поки немає власного `effect` нового закляття.
- У бою герой кастує сам: перший каст через 2 с, далі кожні 4 с (один каст за «раунд»), поки є мана;
  якщо кастувати нема користі - пробує знову через 1 с. Окремого кулдауну в заклять немає.
- Що й на кого кастувати, вирішує `game/spellAdvisor.js`: для кожного закляття шукає найкращу ціль і рахує користь
  в очках здоров'я (додаткова шкода ворогу + вбережене своїм). Шкода важить більше по небезпечних на одиницю
  здоров'я, чари рахуються за реальний час бою юніта. Далі `SpellManager.castBest`: користь / мана (дешевше за
  частку мани на каст - як безкоштовне), кожен повтор за бій важить 1/2, 1/3... Нову дію в `stats` треба
  додати і в `SpellAdvisor.statWorth`, інакше герой її не кастуватиме.
- Вигляд: `effect` закляття - спрайт ефекту `spell_<id>` (`game_configs/effects/spell_*.json`,
  `sprites/effects/spell_*.png`, ефекти Heroes 3), грає на кожному юніті, якого зачепило
  закляття. `visual.kind: "projectile"` (чарівна стріла, крижана стріла) - снаряд летить від героя
  (анімації `fly0`…`fly4`: від горизонталі до вертикалі вниз, вліво дзеркально), ефект влучання
  запускається, коли він долітає. `"chain"` (ланцюгова блискавка) - розряд `bolt` від героя до цілі й від цілі до цілі. Все це тільки візуал: на бій не впливає. `alpha` в
  `effects.json` - прозорість ефекту (за замовчуванням 0.5).
- Поле бою: `game/battlefield.js` (`FIELD_SCALE`) - сітка й роздільність канвасу; клітинка
  тих самих пікселів, тож менший масштаб = дрібніші юніти на екрані й більше клітинок.

### Як це зберігається і чому бій однаковий в обох гравців

Стан гравця пишеться разом з його юнітами (`player1_objects`/`player2_objects`) у службові ключі
`_unlocked` і `_hero`, тому сервер і БД не змінювались. Старі збереження (`_upgrades`, старий
формат героя) перетворюються при завантаженні. Обидва клієнти читають однакові дані, бонуси
застосовуються при створенні юнітів, а закляття рахуються тільки на анімаційних тіках бою з
фіксованим порядком і вибором цілей, тож результат бою збігається. Випадковість (ріст навичок
на новому рівні) рахує тільки власник героя і зберігає результат.

Код: `game/progression.js` (правила), `game/spellManager.js` (магія в бою),
`input/progressionPanels.js` (панелі та кнопки).


## Перки юнітів (game/perks.js, game_configs/perks.json)

Особливості істот з docs/heroes3. Дані — `game_configs/perks.json` (ключ = unitType, у тому числі юніти 2 рівня), логіка — `PerkSystem`.
Усе детерміновано для lockstep: замість шансу — "кожен N-й удар" (`every`), тривалість у секундах бою.

- Шкода: `hates` (+50% по цілях), `jousting` (+5% за пройдену клітинку, `joustImmune` гасить), `ignoreDefense` (% захисту цілі), `deathBlow`, `luck` (подвійний удар кожен N-й).
- Подвійний удар: `strikesTwice` (Хрестоносець, Вовк-рейдер), `shootsTwice` (Стрілець, Великий ельф) - другий удар тієї ж атаки з тими самими перками.
- Мана: `manaDrain {amount, every}` (Примара забирає ману ворожого героя), `magicChannel {percent}` (Фамільяр: свій герой отримує % мани, витраченої ворожим).
- Снаряд по площі (races.json `bulletConfig`): `aoeRadius`, `aoeDamageMultiplier`, `hitEffect`, `aoeHitsAllies` (б'є й своїх), `aoeSkipUndead` (нежить не чіпає) - хмара Ліча, куля Магога. У покращення можна задати `upgrade.bulletConfig`, він доповнює снаряд базового юніта. `upgrade.stats` може вмикати стрільбу (`isRanged`, `maxShots`, `minRangeDistance`, `maxRangeDistance`) - так стріляють Майстер-гремлін, Титан, Штормовий і Крижаний елементалі. Якщо в спрайті юніта немає кадру `bullet`, снаряд береться з `bulletSprite` (ефект) і `bulletAnimation` (напр. `spell_magic_arrow` / `fly0`), а постріл грає анімацію `attack`.
- "Раунд" Heroes 3 = `progression.magic.roundSeconds` (4 с): регенерація, отрута, тривалість чар.
- Після удару (`onHit`): curse, weakness, disease, aging, petrify, blind, paralyze, bind, acid, dispel, poison, deathStare, lightning. Тимчасові ефекти — ворожі чари в `spellManager.buffs` (stun → `canAct=false`).
- Захист: `fireShield`, `regeneration`, `spellImmune` (до рівня/школи/списку), `spellResist`, `resistAura`, `vulnerable`.
- Атака по площі: `breath`, `attackAllAdjacent`, `threeHeads` задають `areaAttack`, якщо в конфігу юніта його нема; `lifeDrain` → вампіризм.
- Ще не зроблено: політ, відповідь на удар, мораль, чаклування істот, воскресіння, облога.
- Тест: `debug/desyncTest.js` порівнює бої з перками між двома світами.
- Баланс: `node debug/arena.mjs [боїв на юніт] [бюджет] [фільтр]` - армії одного типу на рівне золото б'ються між собою (без героїв), на виході вінрейт кожного юніта. Працює в Node без браузера.
- Істоти-чаклуни: `caster {spells, mastery, power, casts}` - Огр-маг (Жага крові), Майстер-джин і Чарівник (корисні чари по черзі), Феєричний дракон (бойові закляття + `naturalMirror`). Каст без мани героя, раз на раунд, `casts` разів за бій.
- Повернення в бій: `rebirth` (Фенікс), `resurrectAlly` (Архангел), `summonDemon` (Пітлорд). Відроджений юніт той самий (той самий id); новий юніт - `ObjectManager.spawnBattleUnit` (id = найбільший + 1, `isSummoned`, у базу не пишеться).

## Гра проти бота і завершення гри

- Хост у лобі садить бота на місце другого гравця (`set_bot`), вибирає йому силу, а в класичному режимі й расу.
  Рівні сили - `DIFFICULTIES` у `game/bot/roomBot.js`: слабші роблять частину покупок навмання (`mistakes` у `playRound`),
  `expert` має більше золота. Вибраний рівень лежить у `_bot.difficulty`.
  Бот - рядок у `users` з паролем `!bot` (не хеш, увійти під ним не можна), сервер створює його сам; міграція БД не потрібна.
- Хід бота рахує браузер хоста на початку кожного раунду: `game/bot/roomBot.js` (`get_bot_turn` → `save_bot_turn`),
  рішення - `game/bot/bot.js`, той самий код, що й у навчанні. Стан бота між раундами - ключ `_bot` у `player2_objects`.
- Навчені боти для гри - `game_configs/bots.json` (`node bots/export-bots.mjs`).
- Кнопка "Завершити гру" (`data-end-game`) закриває кімнату для обох (`close_room`); суперник дізнається з `heartbeat` (`room_closed`).

## Боти, самогра і баланс (`bots/`)

- На сайт `bots/` не деплоїться: `.cpanel.yml` копіює лише перелічені папки.

- Боти грають повні матчі за правилами кімнати без браузера (той самий бій `game/battleSimulation.js`),
  вчаться еволюцією і підбирають баланс. Докладно: `bots/README.md`.
- Ціни і характеристики юнітів у `races.json` - оригінальні з Heroes 3 (масштаб вище), без поправок ботів;
  `apply-balance.mjs --write` їх перезапише. Ціни заклять у `spells.json` і плата за відкриття 2 рівня
  (`unlockCostMultiplier` у `progression.json`) підібрані ботами; результати й порівняння "до/після" - `bots/results/`.
- Після зміни юнітів або правил: `node bots/calibrate.mjs --state bots-data/state.json --workers 4`
  (ціни за силою), потім `node bots/train.mjs --state bots-data/state.json --minutes 30 --workers 4 --tune`,
  звіт `node bots/report.mjs`, перенесення в гру `node bots/apply-balance.mjs --state bots-data/state.json --write`.
- Журнал бою (`game/battleLogger.js`) у ботах вимкнено: інакше пам'ять росте з кожною атакою.
- Переглядач боїв ботів: `npm run viewer` (локальна сторінка з анімаціями гри, бій крутить `bots/viewer-battle.js`
  тим самим рушієм і рендером). Після змін у бою чи рендері: `npm run check-viewer`.
