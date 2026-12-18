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

- **Animation Editor**: `redactor/redactor.html` - візуальний редактор анімацій спрайтів
- **Автопідбір кадрів**: `redactor/auto_frames.html` - сам знаходить кадри на спрайтлисті, групує їх в анімації і зберігає готовий JSON юніта
- **Stats Editor**: `redactor/unit_stats_redactor.html` - редактор характеристик юнітів
- **Debug Mode**: Клавіша ` для включення режиму налагодження з візуалізацією сітки
- **Auto-deployment**: `deploy.js` script для автоматичного деплою на cPanel

## Unit Connection System (Підключення нових юнітів)

Для додавання нового юніта в гру потрібно 2 кроки (третій - за бажанням):

**Найшвидше:** відкрийте `redactor/auto_frames.html`, завантажте PNG спрайтлиста, натисніть
«Сканувати», перевірте анімації (кожна програється в картці), за потреби змініть назву,
вимкніть зайві кадри кліком, розділіть Alt+кліком або з'єднайте сусідні групи, потім
«Зберегти JSON» і покладіть файл у `/game_configs/units/`, а PNG - у `/sprites/`.
Можна відкрити одразу з файлом: `redactor/auto_frames.html?src=../sprites/unit_name.png`.
Що враховує автопідбір: анімація, яка не влізла в рядок і продовжується з початку наступного
(неповного) рядка, збирається в одну; idle - найвища анімація персонажа на листі, move - наступна
за нею, attack - середня з трійки однакових за довжиною анімацій (удар вгору/прямо/вниз); іконка - найвища
«картинка в рамці», а дрібні квадратні спрайти поряд з нею (міні-іконки) не вважаються снарядом.
Анімація рветься лише там, де в сітці пропущене місце (крок між центрами кадрів, а не проміжок між
рамками), тож широкі лежачі кадри смерті не відриваються; відірвані крихітні шматочки (пір'я, бризки)
приєднуються до свого кадру.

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

## Прокачка: покращення юнітів, герої, магія

Усе налаштовується в JSON, код міняти не треба.

### Покращення юнітів до 2 рівня (`/game_configs/progression.json` → `unitUpgrade`)

- Кнопка ▲ на іконці юніта (тіри I-IV) покращує цей тип юніта назавжди на гру за золото.
  Усі такі юніти на полі й нові куплені стають 2 рівня (золотий значок над юнітом).
- Типово: здоров'я ×1.3, атака і постріл ×1.25, атаки й рух на 10% швидші,
  ціна юніта ×1.3, ціна покращення = ціна юніта ×3.
- Для окремого юніта можна задати свої значення в races.json:

```json
"archer": {
  "...": "...",
  "upgrade": {
    "name": "Майстер-лучник",
    "upgradeCost": 400,
    "cost": 190,
    "stats": { "health": 55, "attackDamage": 12, "bulletDamage": 32 },
    "spriteKey": "archer_lvl2"
  }
}
```

`spriteKey` - окремий спрайт для 2 рівня (`/game_configs/units/archer_lvl2.json`); якщо його
немає, використовується звичайний спрайт.

### Герої (`/game_configs/heroes.json`)

- Вкладка «Герой» праворуч: гравець один раз наймає героя.
- Атака героя: +3% шкоди всім юнітам за очко, захист: +3% здоров'я за очко,
  сила магії посилює закляття, знання дає ману (10 за очко).
- Досвід: +1 за кожен раунд і ще +1 за перемогу; рівні - `hero.levelXp` у progression.json.
- Спеціальність (`specialty.type`): `meleeDamage`, `rangedDamage`, `health`, `moveSpeed`,
  `spellPower`, `mana`.

### Магія (`/game_configs/spells.json`)

- Вкладка «Магія»: закляття вивчаються за золото; рівень закляття відкривається рівнем героя
  (1 рівень - одразу, 2 - з 3 рівня героя, 3 - з 5, 4 - з 7).
- У бою герой сам кастує вибрані закляття по черзі: перший каст через 2 с, далі кожні 4 с,
  поки є мана (мана повна на початку кожного бою).
- Типи: `damage`, `heal`, `buff`; цілі: `weakestEnemy`, `strongestEnemy`, `densestEnemyArea`,
  `mostWoundedAllyArea`, `allAllies`; ланцюг: `jumps` + `falloff`.
- Сила = `base + perPower × сила магії героя`.

### Як це зберігається і чому бій однаковий в обох гравців

Стан гравця пишеться разом з його юнітами (`player1_objects`/`player2_objects`) у службові ключі
`_upgrades` і `_hero`, тому сервер і БД не змінювались. Обидва клієнти читають однакові дані,
бонуси застосовуються при створенні юнітів, а закляття рахуються тільки на анімаційних тіках
бою з фіксованим порядком і вибором цілей, тож результат бою збігається.

Код: `game/progression.js` (правила), `game/spellManager.js` (магія в бою),
`input/progressionPanels.js` (панелі та кнопки).

