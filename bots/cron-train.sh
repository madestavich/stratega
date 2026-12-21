#!/bin/sh
# Короткий сеанс навчання ботів для cron на хостингу (cPanel).
# Кожен запуск грає кілька хвилин і зберігає стан; наступний продовжує з того ж місця.
#
# Приклад рядка для cPanel → Cron Jobs (кожні 15 хвилин):
#   */15 * * * * /bin/sh $HOME/repositories/stratega/bots/cron-train.sh
#
# Налаштування через змінні середовища (можна дописати перед командою в рядку cron):
#   BOTS_DATA     де зберігати стан і звіти (за замовчуванням $HOME/stratega-bots, поза public_html)
#   BOTS_MINUTES  скільки хвилин грати за запуск (4: менше за інтервал cron і ліміти хостингу)
#   BOTS_REST     частка часу на паузи між матчами, 0..0.9 (0.5 - процесор зайнятий половину сеансу)
#   BOTS_TUNE     1 - підбирати ціни, 0 - тільки вчити ботів (1)
#   NODE_BIN      шлях до node, якщо автопошук не знайшов

REPO="$(cd "$(dirname "$0")/.." && pwd)"
DATA="${BOTS_DATA:-$HOME/stratega-bots}"
MINUTES="${BOTS_MINUTES:-4}"
REST="${BOTS_REST:-0.5}"
TUNE="${BOTS_TUNE:-1}"
mkdir -p "$DATA"

find_node() {
  if [ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ]; then echo "$NODE_BIN"; return; fi
  if command -v node >/dev/null 2>&1; then command -v node; return; fi
  # CloudLinux / cPanel "Setup Node.js App": /opt/alt/alt-nodejsNN, найновіша версія
  for n in $(ls -d /opt/alt/alt-nodejs*/root/usr/bin/node 2>/dev/null | sort -V -r); do
    [ -x "$n" ] && { echo "$n"; return; }
  done
  for n in "$HOME"/nodevenv/*/*/bin/node; do
    [ -x "$n" ] && { echo "$n"; return; }
  done
}
NODE="$(find_node)"
if [ -z "$NODE" ]; then
  echo "$(date '+%F %T') node не знайдено (див. bots/README.md)" >> "$DATA/train.log"
  exit 1
fi

TUNE_FLAG=""
[ "$TUNE" = "1" ] && TUNE_FLAG="--tune"
cd "$REPO" || exit 1
# перший запуск: стартові боти, вже навчені самогрою (bots/seed-state.json)
[ -f "$DATA/state.json" ] || cp "$REPO/bots/seed-state.json" "$DATA/state.json"
# раз на добу - коротке уточнення калібрування цін за силою (~3 хв), щоб ціни встигали за змінами гри
if [ "$TUNE" = "1" ] && [ -f "$DATA/state.json" ]; then
  if [ ! -f "$DATA/.calibrated" ] || [ -n "$(find "$DATA/.calibrated" -mmin +1440 2>/dev/null)" ]; then
    touch "$DATA/.calibrated"
    nice -n 19 "$NODE" bots/calibrate.mjs --state "$DATA/state.json" --iterations 1 --battles 8 >> "$DATA/train.log" 2>&1
    exit 0
  fi
fi
# nice: найнижчий пріоритет, сайт завжди отримує процесор першим
nice -n 19 "$NODE" bots/train.mjs --state "$DATA/state.json" --minutes "$MINUTES" --rest "$REST" $TUNE_FLAG --workers 1 >> "$DATA/train.log" 2>&1
# звіт і накладка цін (balance.json) після кожного сеансу
nice -n 19 "$NODE" bots/report.mjs --state "$DATA/state.json" > /dev/null 2>> "$DATA/train.log"
# лог не росте безмежно
tail -n 2000 "$DATA/train.log" > "$DATA/train.log.tmp" && mv "$DATA/train.log.tmp" "$DATA/train.log"
