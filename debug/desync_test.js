// Сторінка тесту розсинхрону: керування прогоном і показ результату (логіка - desyncTest.js)
import { loadShared, generateBattle, runBattle } from "./desyncTest.js";

const $ = (id) => document.getElementById(id);
const counters = { battles: 0, okCount: 0, timeouts: 0, ticks: 0 };
let shared = null;
let running = false;
let stopRequested = false;

const originalLog = console.log;
function muteGameLogs(on) {
  console.log = on ? () => {} : originalLog;
}

function setCounter(name, value) {
  counters[name] = value;
  $(name).textContent = value.toLocaleString("uk-UA");
}

function log(text) {
  const line = document.createElement("div");
  line.textContent = text;
  $("log").prepend(line);
  while ($("log").childElementCount > 300) $("log").lastChild.remove();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
}

function describeBattle(battle) {
  const army = (a) =>
    Object.entries(a)
      .filter(([k]) => !k.startsWith("_"))
      .map(([k, v]) => `${k}×${v.length}`)
      .join(", ");
  const hero = (a) => (a._hero ? `${a._hero.id} (рів. ${a._hero.level}, ${a._hero.spells.join(", ") || "без заклять"})` : "без героя");
  return (
    `Творець (${battle.races[0]}): ${army(battle.p1)}; герой ${hero(battle.p1)}${battle.p1._groups ? "; є група" : ""}\n` +
    `Гість (${battle.races[1]}): ${army(battle.p2)}; герой ${hero(battle.p2)}${battle.p2._groups ? "; є група" : ""}`
  );
}

function showDesync(battle, result, options) {
  const d = result.divergence;
  const seconds = (d.tick / 36).toFixed(2);
  const rows = d.diff
    .slice(0, 40)
    .map((r) => `<tr><td>${escapeHtml(r.a)}</td><td>${escapeHtml(r.b)}</td></tr>`)
    .join("");
  const conditions = [
    options.differentTiming ? "різний FPS" : "однаковий FPS",
    options.differentPause ? `пауза перед боєм ${battle.preBattleMs[0]} / ${battle.preBattleMs[1]} мс` : "без паузи",
  ].join(", ");
  $("result").innerHTML = `
    <div class="bad">Розсинхрон! Сід ${battle.seed}, тік ${d.tick} (${seconds} с бою)</div>
    <div class="note">Умови: ${conditions}. Різних рядків: ${d.diff.length}${d.diff.length > 40 ? " (показано 40)" : ""}.</div>
    <pre class="note">${escapeHtml(describeBattle(battle))}</pre>
    <table><tr><th>Творець (A)</th><th>Гість (B)</th></tr>${rows}</table>
    <p class="note">Дані бою (формат БД) - для відтворення:</p>
    <textarea readonly>${escapeHtml(JSON.stringify({ battle, options, divergence: d }, null, 1))}</textarea>
  `;
}

async function runOne(seed, options) {
  const battle = generateBattle(seed, shared.ctx, shared.configLoader, shared.rules);
  const result = await runBattle(shared, battle, options, () => stopRequested);
  if (result.status === "stopped") return result;
  setCounter("battles", counters.battles + 1);
  setCounter("ticks", counters.ticks + result.ticks);
  if (result.timeout) setCounter("timeouts", counters.timeouts + 1);
  if (result.status === "ok") {
    setCounter("okCount", counters.okCount + 1);
    log(
      `сід ${seed}: ${result.units} юнітів, ${(result.ticks / 36).toFixed(1)} с, ` +
        (result.timeout ? "ліміт часу" : result.winner ? `перемогла команда ${result.winner}` : "нічия") +
        " - збігається"
    );
  } else {
    log(`сід ${seed}: РОЗСИНХРОН на тіку ${result.divergence.tick}`);
    showDesync(battle, result, options);
  }
  return result;
}

function readOptions() {
  return { differentTiming: $("timing").checked, differentPause: $("pause").checked };
}

function setRunning(on) {
  running = on;
  $("start").disabled = on;
  $("replay").disabled = on;
  $("stop").disabled = !on;
  muteGameLogs(on && $("mute").checked);
}

$("start").addEventListener("click", async () => {
  if (running || !shared) return;
  stopRequested = false;
  setRunning(true);
  $("result").innerHTML = "";
  let seed = Number($("seed").value) || 1;
  const options = readOptions();
  try {
    while (!stopRequested) {
      $("status").textContent = `Бій із сідом ${seed}...`;
      const result = await runOne(seed, options);
      if (result.status === "desync") {
        $("status").textContent = `Знайдено розсинхрон (сід ${seed}). Наступний прогін почнеться з ${seed + 1}.`;
        $("seed").value = seed + 1;
        break;
      }
      seed++;
      $("seed").value = seed;
    }
    if (stopRequested) $("status").textContent = `Зупинено. Наступний сід: ${seed}.`;
  } catch (e) {
    $("status").textContent = `Помилка: ${e.message}`;
    console.error(e);
  } finally {
    setRunning(false);
  }
});

$("stop").addEventListener("click", () => {
  stopRequested = true;
});

$("replay").addEventListener("click", async () => {
  if (running || !shared) return;
  stopRequested = false;
  setRunning(true);
  const seed = Number($("seed").value) || 1;
  $("result").innerHTML = "";
  $("status").textContent = `Повтор бою із сідом ${seed}...`;
  try {
    const result = await runOne(seed, readOptions());
    if (result.status === "ok") {
      $("result").innerHTML = `<div class="ok">Сід ${seed}: бій збігається в обох гравців.</div>`;
    }
    $("status").textContent = "Готово.";
  } catch (e) {
    $("status").textContent = `Помилка: ${e.message}`;
    console.error(e);
  } finally {
    setRunning(false);
  }
});

(async () => {
  $("seed").value = Math.floor(Math.random() * 1e6) + 1;
  try {
    shared = await loadShared();
    $("status").textContent = "Готово. Натисніть «Старт».";
  } catch (e) {
    $("status").textContent = `Не вдалося завантажити конфіги: ${e.message}`;
    console.error(e);
  }
})();
