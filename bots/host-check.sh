#!/bin/sh
# Перевірка хостингу для навчання ботів: чи є node, скільки ядер і пам'яті, чи не вбиває
# хостинг процес за хвилину роботи, і як швидко там грається матч.
# Запуск: у cPanel → Terminal:  sh ~/repositories/stratega/bots/host-check.sh
# або разовим cron-завданням (вивід прийде листом на пошту акаунта cPanel).
# Нічого не встановлює і не змінює, крім тимчасової папки /tmp/stratega-host-check.

REPO="$(cd "$(dirname "$0")/.." && pwd)"
echo "== Stratega: перевірка хостингу для ботів =="
echo "Дата: $(date)"
echo "Користувач: $(id -un), репозиторій: $REPO"
echo
NODE=""
if command -v node >/dev/null 2>&1; then NODE="$(command -v node)"; fi
[ -z "$NODE" ] && for n in $(ls -d /opt/alt/alt-nodejs*/root/usr/bin/node 2>/dev/null | sort -V -r); do [ -x "$n" ] && NODE="$n" && break; done
[ -z "$NODE" ] && for n in "$HOME"/nodevenv/*/*/bin/node; do [ -x "$n" ] && NODE="$n" && break; done
if [ -z "$NODE" ]; then
  echo "node: НЕ ЗНАЙДЕНО. Потрібен Node.js 18+ (cPanel → Setup Node.js App) - без нього навчання на цьому хостингу не запуститься."
  ls -d /opt/alt/alt-nodejs* 2>/dev/null
  exit 1
fi
echo "node: $NODE ($("$NODE" -v))"
echo "Ядер: $(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN)"
echo "Ліміти процесу (ulimit -a):"
ulimit -a 2>/dev/null | sed 's/^/  /'
if [ -r /proc/self/cgroup ]; then echo "cgroup:"; head -5 /proc/self/cgroup | sed 's/^/  /'; fi
command -v lvectl >/dev/null 2>&1 && echo "CloudLinux LVE: є"
echo
echo "Пробний сеанс навчання на 1 хвилину (найнижчий пріоритет)..."
rm -rf /tmp/stratega-host-check && mkdir -p /tmp/stratega-host-check
START=$(date +%s)
cd "$REPO" && nice -n 19 "$NODE" bots/train.mjs --state /tmp/stratega-host-check/state.json --minutes 1 --per-hero 1 --workers 1
CODE=$?
END=$(date +%s)
echo "Код виходу: $CODE, тривав $((END - START)) с (очікується ~60-70 с)."
if [ "$CODE" -ne 0 ] || [ $((END - START)) -lt 50 ]; then
  echo "ПРОБЛЕМА: процес завершився раніше або з помилкою - можливо, хостинг обмежує тривалі процеси."
else
  echo "OK: хвилинний процес відпрацював. Матчів за хвилину: $("$NODE" -e "console.log(require('/tmp/stratega-host-check/state.json').matches)")"
fi
rm -rf /tmp/stratega-host-check
