# Баланс Stratega після самогри ботів (21.12.2026)

Усього 41 787 матчів самогри (кожен 8-16 раундів) і ~120 000 боїв калібрування.

## Що було не так ("до", ціни з main)

- Раси дуже нерівні і завжди ті самі: Tower 74%, Conflux 70%, Rampart 63% проти Castle 34%,
  Necropolis 24% (найкращі боти кожної раси одне проти одного, 192 матчі на расу). Розкид 50 в.п.
- Армії зводились до одного юніта: 97% золота Inferno - демони, 99% Rampart - дендроїди, 91% Castle - лучники.
- Ціна не відповідала силі: юніт проти випадкових армій на рівне золото в середньому
  відхилявся від "чесних" 50% на 15,7 в.п. Рої дешевих (селяни, хоббіти, феї, гремліни)
  були сильно недооцінені, драконів і більшість 2 рівня - переоцінено.
- 2 рівень майже не брали: покращені істоти слабші за свою ціну (їхні бонуси з Heroes 3
  тут діють не всі), а відкриття коштувало 2 ціни юніта 2 рівня.
- Частину заклять (Точність, Повітряний щит, Вогняна куля, Кільце холоду, Підняття мерців) майже не вчили.

## Що змінено (гармонійно, за одним принципом)

- **Ціни юнітів** відкалібровані за силою в бою: кожен юніт проти випадкових армій усіх рас на
  рівне золото (ліміт 40) на трьох етапах гри. Відхилення 15,7 → 4,0 в.п. Ціни округлені до
  охайних чисел (кратні 5/10/25/50/100), межі 0,45-2 від початкових.
- **Сила** (здоров'я і шкода разом) змінена лише там, де ціни замало: слабкий 2 рівень і
  великі нейтральні дракони посилені (+3..30%), найдешевші рої послаблені (селяни і хоббіти -20%,
  феї -9..11%). 2 рівень завжди щонайменше на 10% дорожчий за 1 рівень.
- **Раси**: однаковий множник цін на всю расу (від -16% Conflux до +15% Rampart) за результатами
  самогри і перевірок.
- **Відкриття 2 рівня** коштує 1 ціну юніта 2 рівня замість 2 (`progression.json`). Перевірка A/B
  на тих самих ботах: частка золота на 2 рівень 4,8% → 15,5%.
- **Закляття**: ціни вивчення від 140 до 450 замість 150/300/500 за рівнем - непопулярні дешевші,
  популярні дорожчі.
- **Бойові машини і нейтрали** - ціни за популярністю в самогрі (машини дешевші: їх майже не брали).

## Результат ("після")

Чотири перевірки на найкращих ботах кожної раси (192-320 матчів на расу): лідер щоразу інший
(Fortress, Necropolis/Rampart, Inferno, Tower) - жодна раса не сильніша за інших сталим чином.
Середній вінрейт за чотири перевірки:

| Раса | До | Після (середнє) |
|---|---|---|
| castle | 34% | 48,5% |
| conflux | 70% | 49,5% |
| dungeon | 40% | 52,5% |
| fortress | 51% | 48,5% |
| inferno | 58% | 50,8% |
| necropolis | 24% | 53,5% |
| rampart | 63% | 50,8% |
| stronghold | 36% | 43,2% |
| tower | 74% | 53,2% |

Розкид середніх: 50 → 10 в.п. В окремій перевірці розкид ще 26-40 в.п.: боти однієї раси
тимчасово знаходять сильнішу тактику, потім інші підтягуються - це динаміка мети, а не ціни.
Stronghold найслабша з чотирьох перевірок у трьох - кандидат для подальшого підбору на сервері.

Армії різноманітніші: у більшості рас 3-6 юнітів мають помітну частку золота (понад 5%), а не
один-два, і в хід пішли 2 рівень і тір 4 (гіганти Tower 19%, гідри Fortress 44%, дияволи Inferno 20%).
Виняток - Castle: лучники досі беруть 69% її золота (з влучними стрільцями - 89%).

## Що лишилось на потім (знайдено ботами)

- Частина юнітів 2 рівня і великі істоти досі рідкі (див. `report.md`, розділ "Слабкі місця").
- Героїв частини рас майже не обирають (Necropolis: Mor, Upyr, Navia, Marena; Castle: Dobrava).
- Бої поодинокими юнітами (не загонами, як у Heroes 3) роблять рої дешевих юнітів сильнішими за
  великих істот за той самий гріш; це поправлено цінами й силою, а не механікою.

## Файли

- `report.md` - звіт останнього навчання (уже з новим балансом); `report-before.md` - за старими цінами.
- `eval.json` - усі перевірки "до" і "після".
- `balance-applied.json` - накладка, перенесена в гру (множники і ціни).

## Зміни цін юнітів (main → ця гілка)

| Раса | Юніт | Ціна була | Ціна стала | Здоров'я було | Здоров'я стало |
|---|---|---|---|---|---|
| castle | pikeman | 50 | 60 | 45 | 45 |
| castle | archer | 85 | 80 | 45 | 45 |
| castle | swordsman | 255 | 230 | 158 | 158 |
| castle | crusader | 340 | 275 | 158 | 158 |
| castle | griffin | 170 | 130 | 112 | 112 |
| castle | royal_griffin | 205 | 140 | 112 | 120 |
| castle | cavalier | 850 | 725 | 450 | 450 |
| castle | champion | 1020 | 800 | 450 | 515 |
| castle | monk | 340 | 275 | 135 | 135 |
| castle | zealot | 380 | 350 | 135 | 145 |
| castle | angel | 2550 | 1500 | 900 | 900 |
| castle | archangel | 4250 | 2150 | 1125 | 1125 |
| conflux | pixie | 20 | 30 | 14 | 13 |
| conflux | sprite | 25 | 35 | 14 | 12 |
| conflux | air_elemental | 210 | 110 | 112 | 112 |
| conflux | storm_elemental | 235 | 160 | 112 | 132 |
| conflux | fire_elemental | 300 | 140 | 158 | 158 |
| conflux | energy_elemental | 340 | 150 | 158 | 175 |
| conflux | water_elemental | 255 | 120 | 135 | 135 |
| conflux | ice_elemental | 320 | 130 | 135 | 135 |
| conflux | earth_elemental | 340 | 150 | 180 | 180 |
| conflux | magma_elemental | 425 | 170 | 180 | 180 |
| conflux | psychic_elemental | 640 | 600 | 338 | 338 |
| conflux | magic_elemental | 680 | 650 | 360 | 360 |
| conflux | firebird | 1275 | 1150 | 675 | 675 |
| conflux | phoenix | 1700 | 1250 | 900 | 900 |
| dungeon | troglodyte | 40 | 55 | 22 | 22 |
| dungeon | infernal_troglodyte | 55 | 65 | 27 | 29 |
| dungeon | harpy | 110 | 70 | 63 | 63 |
| dungeon | harpy_hag | 145 | 75 | 63 | 75 |
| dungeon | beholder | 210 | 160 | 99 | 99 |
| dungeon | evil_eye | 240 | 180 | 99 | 120 |
| dungeon | medusa | 255 | 230 | 112 | 112 |
| dungeon | medusa_queen | 280 | 250 | 135 | 149 |
| dungeon | manticore | 720 | 500 | 360 | 360 |
| dungeon | scorpicore | 890 | 575 | 360 | 425 |
| dungeon | minotaur_king | 490 | 475 | 225 | 240 |
| dungeon | red_dragon | 2125 | 1400 | 810 | 810 |
| dungeon | black_dragon | 3400 | 2150 | 1350 | 1350 |
| fortress | gnoll | 40 | 65 | 27 | 27 |
| fortress | gnoll_marauder | 60 | 70 | 27 | 30 |
| fortress | serpent_fly | 185 | 110 | 90 | 90 |
| fortress | dragon_fly | 205 | 120 | 90 | 90 |
| fortress | greater_basilisk | 340 | 300 | 180 | 180 |
| fortress | gorgon | 445 | 500 | 315 | 315 |
| fortress | mighty_gorgon | 510 | 550 | 315 | 335 |
| fortress | wyvern | 680 | 525 | 315 | 315 |
| fortress | wyvern_monarch | 935 | 575 | 315 | 315 |
| fortress | hydra | 1870 | 1250 | 788 | 788 |
| fortress | chaos_hydra | 2975 | 1500 | 1125 | 1125 |
| inferno | familiar | 50 | 45 | 18 | 21 |
| inferno | gog | 105 | 100 | 58 | 58 |
| inferno | magog | 150 | 110 | 58 | 66 |
| inferno | hell_hound | 170 | 150 | 112 | 112 |
| inferno | cerberus | 210 | 170 | 112 | 115 |
| inferno | demon | 210 | 240 | 158 | 158 |
| inferno | horned_demon | 230 | 275 | 180 | 196 |
| inferno | efreeti | 765 | 700 | 405 | 405 |
| inferno | efreet_sultan | 935 | 775 | 405 | 431 |
| inferno | pit_fiend | 425 | 300 | 202 | 202 |
| inferno | pit_lord | 595 | 375 | 202 | 202 |
| inferno | devil | 2295 | 1050 | 720 | 720 |
| inferno | archdevil | 3825 | 1550 | 900 | 900 |
| necropolis | skeleton | 50 | 55 | 27 | 27 |
| necropolis | walking_dead | 85 | 55 | 68 | 68 |
| necropolis | zombie | 105 | 60 | 90 | 90 |
| necropolis | wight | 170 | 130 | 81 | 81 |
| necropolis | wraith | 195 | 140 | 81 | 88 |
| necropolis | vampire | 305 | 150 | 135 | 135 |
| necropolis | vampire_lord | 425 | 200 | 180 | 180 |
| necropolis | black_knight | 1020 | 1100 | 540 | 540 |
| necropolis | dread_knight | 1275 | 1200 | 540 | 590 |
| necropolis | lich | 470 | 425 | 135 | 135 |
| necropolis | power_lich | 510 | 475 | 180 | 188 |
| necropolis | bone_dragon | 1530 | 1100 | 675 | 675 |
| necropolis | ghost_dragon | 2550 | 1300 | 900 | 900 |
| rampart | centaur | 60 | 55 | 36 | 36 |
| rampart | centaur_captain | 75 | 60 | 45 | 45 |
| rampart | dwarf | 100 | 85 | 90 | 90 |
| rampart | battle_dwarf | 130 | 100 | 90 | 97 |
| rampart | dendroid_guard | 300 | 325 | 248 | 248 |
| rampart | dendroid_soldier | 360 | 350 | 292 | 292 |
| rampart | wood_elf | 170 | 180 | 68 | 68 |
| rampart | grand_elf | 190 | 200 | 68 | 68 |
| rampart | pegasus | 210 | 200 | 135 | 135 |
| rampart | silver_pegasus | 235 | 220 | 135 | 149 |
| rampart | unicorn | 720 | 775 | 405 | 405 |
| rampart | war_unicorn | 810 | 850 | 495 | 517 |
| rampart | green_dragon | 2040 | 1650 | 810 | 810 |
| rampart | gold_dragon | 3400 | 2200 | 1125 | 1125 |
| stronghold | goblin | 35 | 45 | 22 | 22 |
| stronghold | hobgoblin | 40 | 50 | 22 | 26 |
| stronghold | wolf_rider | 85 | 75 | 45 | 45 |
| stronghold | wolf_raider | 120 | 90 | 45 | 45 |
| stronghold | orc | 130 | 110 | 68 | 68 |
| stronghold | orc_chieftain | 140 | 130 | 90 | 107 |
| stronghold | ogre | 255 | 220 | 180 | 180 |
| stronghold | ogre_magi | 340 | 240 | 270 | 270 |
| stronghold | roc | 510 | 400 | 270 | 270 |
| stronghold | thunderbird | 595 | 450 | 270 | 309 |
| stronghold | cyclops_king | 935 | 700 | 315 | 359 |
| stronghold | behemoth | 1275 | 1050 | 720 | 720 |
| stronghold | ancient_behemoth | 2550 | 1600 | 1350 | 1350 |
| neutral | peasant | 10 | 20 | 4 | 3 |
| neutral | halfling | 35 | 45 | 18 | 14 |
| neutral | boar | 130 | 50 | 68 | 68 |
| neutral | rogue | 85 | 60 | 45 | 45 |
| neutral | nomad | 170 | 110 | 135 | 135 |
| neutral | mummy | 255 | 100 | 135 | 135 |
| neutral | sharpshooter | 340 | 210 | 68 | 68 |
| neutral | troll | 425 | 250 | 180 | 180 |
| neutral | gold_golem | 425 | 210 | 225 | 225 |
| neutral | diamond_golem | 640 | 250 | 270 | 270 |
| neutral | enchanter | 640 | 575 | 135 | 135 |
| neutral | faerie_dragon | 8500 | 2900 | 2250 | 2925 |
| neutral | rust_dragon | 12750 | 4400 | 3375 | 4021 |
| neutral | crystal_dragon | 17000 | 5800 | 3600 | 4680 |
| neutral | azure_dragon | 25500 | 8700 | 4500 | 4929 |
| tower | gremlin | 25 | 40 | 18 | 18 |
| tower | master_gremlin | 35 | 50 | 18 | 17 |
| tower | stone_gargoyle | 110 | 75 | 72 | 72 |
| tower | obsidian_gargoyle | 135 | 85 | 72 | 87 |
| tower | stone_golem | 130 | 120 | 135 | 135 |
| tower | iron_golem | 170 | 130 | 158 | 158 |
| tower | mage | 300 | 275 | 112 | 112 |
| tower | arch_mage | 380 | 300 | 135 | 143 |
| tower | genie | 470 | 250 | 180 | 180 |
| tower | master_genie | 510 | 300 | 180 | 180 |
| tower | naga | 935 | 675 | 495 | 495 |
| tower | naga_queen | 1360 | 750 | 495 | 495 |
| tower | giant | 1700 | 1150 | 675 | 675 |
| tower | titan | 4250 | 2400 | 1350 | 1350 |
| war_machines | first_aid_tent | 300 | 210 | 150 | 150 |
| war_machines | ammo_cart | 250 | 180 | 100 | 100 |
| war_machines | ballista | 600 | 425 | 200 | 200 |
| war_machines | catapult | 700 | 500 | 300 | 300 |
