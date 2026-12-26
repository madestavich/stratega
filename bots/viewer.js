/**
 * Сторінка переглядача боїв ботів (bots/viewer.html). Матч грає сервер (bots/viewer-server.mjs)
 * тим самим кодом, що й навчання, і віддає армії кожного раунду. Тут кожен бій крутиться рушієм
 * і рендером самої гри: SimWorld (як у тесті розсинхрону), advanceSimulation, objectManager.renderAll,
 * spellManager.render і фон карти. Сторінка рахує відбиток бою так само, як навчання, і порівнює.
 */
import { loadShared } from "../debug/desyncTest.js";
import { MapRenderer } from "../game_map/mapRender.js";
import { TICKS_PER_SECOND, createBattle, idle, startBattle as begin, step, isOver, verdict, render as drawBattle } from "./viewer-battle.js";

const SPEEDS = [0.5, 1, 2, 4, 8];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pretty = (k) => String(k).replace(/_/g, " ");

// ---------- стан сторінки ----------
let shared = null;
let map = null;
let botsData = null;
let match = null;
let roundIndex = -1;
let speed = 1;
let paused = false;
let lastTs = 0;
let loadToken = 0;

/** Бій, що зараз на екрані */
let battle = null; // { w, round, phase: "placement"|"battle"|"ended", dig, finished, stopped, endedFor, placementFor, checked }

function setStatus(text, cls = "muted") {
  const el = $("status");
  el.className = cls;
  el.textContent = text;
}

// ---------- список ботів ----------
function botLabel(b) {
  const share = b.winShare === null ? "  -" : `${String(b.winShare).padStart(3)}%`;
  return `${b.kind === "hall" || b.inHall ? "★" : " "} ${String(b.rating).padStart(4)}  ${share}  ${String(b.games).padStart(3)} ігор  ${b.heroName || "без героя"}`;
}

function fillRaces() {
  const races = Object.keys(botsData.races);
  for (const [sel, pick] of [
    [$("raceA"), races[0]],
    [$("raceB"), races[1] || races[0]],
  ]) {
    const was = sel.value;
    sel.innerHTML = races.map((r) => `<option value="${esc(r)}">${esc(r === "all" ? "усі раси (all)" : r)}</option>`).join("");
    sel.value = races.includes(was) ? was : pick;
  }
  fillBots("A");
  fillBots("B");
}

function botsFor(side) {
  const r = botsData.races[$(`race${side}`).value] || { pop: [], hall: [] };
  const list = [...r.pop, ...($(`hall${side}`).checked ? r.hall : [])];
  return list.sort((a, b) => b.rating - a.rating);
}

function fillBots(side) {
  const sel = $(`bot${side}`);
  const was = sel.value;
  const list = botsFor(side);
  sel.innerHTML = list.map((b) => `<option value="${esc(b.id)}">${esc(botLabel(b))}</option>`).join("");
  sel.value = list.some((b) => b.id === was) ? was : list[0]?.id || "";
  showBot(side);
}

function findBot(id) {
  for (const r of Object.values(botsData.races)) for (const b of [...r.pop, ...r.hall]) if (b.id === id) return b;
  return null;
}

function showBot(side) {
  const b = findBot($(`bot${side}`).value);
  $(`info${side}`).innerHTML = b
    ? `<b>${esc(b.id)}</b>${b.kind === "hall" ? " (зала слави)" : b.inHall ? " (і в залі слави)" : ""}<br>Elo ${b.rating}, виграно ${b.winShare ?? "-"}% раундів за ${b.games} ігор, покоління ${b.gen ?? "-"}<br>Герой: ${esc(b.heroName || "немає")}. Найбільше любить: ${esc(b.likes.join(", ") || "-")}`
    : "";
}

async function loadBots() {
  const res = await fetch("/api/bots", { cache: "no-store" });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  if (botsData && botsData.balanceId !== data.balanceId) {
    setStatus("Навчання змінило баланс (ціни чи силу). Оновіть сторінку (F5), щоб гра взяла нові конфіги.", "warn");
  }
  botsData = data;
  const when = data.updated ? `, збережено ${new Date(data.updated).toLocaleString("uk-UA")}` : "";
  $("source").textContent = `Боти з ${data.source}: ${data.matches.toLocaleString("uk-UA")} матчів навчання${when}. Умови: ${data.settings.text}. ★ - зала слави. Стовпці: Elo, частка виграних раундів, ігор, герой.`;
  const s = data.settings;
  const defaults = { roundCount: s.typicalRounds, gold: s.startingMoney, income: s.roundIncome, unitLimit: s.maxUnitLimit, battleTime: s.maxBattleSeconds };
  for (const [id, v] of Object.entries(defaults)) if (!$(id).value) $(id).value = v;
  fillRaces();
}

// ---------- матч ----------
async function playMatchClick() {
  const a = $("botA").value;
  const b = $("botB").value;
  if (!a || !b) return setStatus("Виберіть обох ботів.", "warn");
  if (!$("seed").value) $("seed").value = 1 + Math.floor(Math.random() * 1e6);
  const params = new URLSearchParams({ a, b, rounds: $("roundCount").value, seed: $("seed").value, gold: $("gold").value, income: $("income").value, "unit-limit": $("unitLimit").value, "battle-time": $("battleTime").value });
  $("play").disabled = true;
  setStatus("Боти купують і розставляють армії, сервер грає матч...");
  try {
    const res = await fetch(`/api/match?${params}`, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    if (data.balanceId !== botsData.balanceId) {
      setStatus("Навчання змінило баланс. Оновіть сторінку (F5) і зіграйте матч ще раз, інакше бої на екрані не збігатимуться з навчанням.", "warn");
    } else setStatus(`Матч зіграно за ${(data.ms / 1000).toFixed(1)} с. Дивіться раунди нижче.`);
    match = data;
    showMatch();
    await loadRound(0, true);
  } catch (e) {
    setStatus(`Не вдалося: ${e.message}`, "bad");
  } finally {
    $("play").disabled = false;
  }
}

function sideName(n) {
  return n === 1 ? "лівий" : n === 2 ? "правий" : "нічия";
}

function showMatch() {
  const [pa, pb] = match.players;
  const t = $("scoreTitle");
  t.style.display = "";
  t.textContent = `Рахунок ${match.score[0]} : ${match.score[1]} - ${match.winner ? `переміг ${sideName(match.winner)} (${match.winner === 1 ? pa.race : pb.race})` : "нічия"}`;
  $("rounds").innerHTML = match.rounds
    .map((r, i) => `<button data-i="${i}" class="w${r.winner}" title="Раунд ${r.round}: ${sideName(r.winner)}${r.timeout ? ", за часом" : ""}">${r.round}${r.winner === 1 ? "◀" : r.winner === 2 ? "▶" : "="}</button>`)
    .join("");
  for (const btn of $("rounds").querySelectorAll("button")) btn.onclick = () => loadRound(+btn.dataset.i, false);
  const fmt = (p) => `${p.race}: витрачено ${Object.values(p.spent).reduce((s, x) => s + x, 0)} золота, юнітів ${p.units}${p.hero ? `, герой ${heroName(p.hero)} рівня ${p.heroLevel}` : ""}`;
  $("matchNote").innerHTML = `Зліва ${esc(fmt(pa))}.<br>Справа ${esc(fmt(pb))}.<br>Кнопки раундів: ◀ виграв лівий, ▶ правий, = нічия. Сід ${match.seed}, раундів ${match.rounds}.`;
}

function heroName(id) {
  return shared.rules.heroDef(id)?.name || id;
}
function spellName(id) {
  return shared.rules.spells?.[id]?.name || id;
}

function actionText(a) {
  const [verb, ...rest] = a.split(" ");
  const arg = rest.join(" ");
  switch (verb) {
    case "buy": return `купив ${pretty(arg)}`;
    case "upgrade": return `покращив ${pretty(arg)} до 2 рівня`;
    case "unlock": return `відкрив 2 рівень ${pretty(arg)}`;
    case "spell": return `вивчив закляття «${spellName(arg)}»`;
    case "hero": return `найняв героя ${heroName(arg)}`;
    case "skill": return `навичка героя: ${pretty(arg)}`;
    case "save": return `відкладає золото (${arg.replace("for ", "на ")})`;
    default: return a;
  }
}

function groupActions(list) {
  const counts = new Map();
  for (const a of list || []) {
    const t = actionText(a);
    counts.set(t, (counts.get(t) || 0) + 1);
  }
  return [...counts].map(([t, n]) => (n > 1 ? `${t} ×${n}` : t));
}

function showRoundInfo(r) {
  const box = (i, cls) => {
    const army = r.armies[i];
    const hero = army._hero;
    const units = Object.entries(army)
      .filter(([k]) => !k.startsWith("_"))
      .map(([k, v]) => `${pretty(k)} ×${v.length}`)
      .join(", ");
    const acts = groupActions(r.actions?.[i]);
    return `<div class="${cls}"><b>${i ? "Справа" : "Зліва"}</b>: ${r.units[i]} юнітів, лишилось ${r.gold[i]} золота${hero ? `, герой ${esc(heroName(hero.id))} (рівень ${hero.level}${hero.spells?.length ? `, закляття: ${esc(hero.spells.map(spellName).join(", "))}` : ""})` : ""}<br>
      <span class="muted">Цього раунду: ${esc(acts.join("; ") || "нічого не купував")}</span><br>
      <span class="muted">Армія: ${esc(units)}</span></div>`;
  };
  $("roundInfo").innerHTML = box(0, "l") + box(1, "r");
}

// ---------- бій ----------
async function loadRound(i, autoStart) {
  if (!match || i < 0 || i >= match.rounds.length) return;
  const token = ++loadToken;
  battle?.w?.spellManager?.stopBattle?.();
  battle = null;
  roundIndex = i;
  for (const btn of $("rounds").querySelectorAll("button")) btn.classList.toggle("on", +btn.dataset.i === i);
  const r = match.rounds[i];
  const b = await createBattle(shared, r);
  await new Promise((res) => setTimeout(res, 0)); // дати дозавантажитись картинкам героїв
  if (token !== loadToken) return;
  battle = Object.assign(b, { endedFor: 0, placementFor: 0, autoStart });
  paused = false;
  showRoundInfo(r);
  $("check").textContent = "";
  updateButtons();
}

function startBattle() {
  if (!battle || battle.phase !== "placement") return;
  begin(battle); // те саме, що startGame у грі і runWorld у навчанні
  paused = false;
  updateButtons();
}

const battleOver = isOver;

function finishBattle() {
  const b = battle;
  b.phase = "ended";
  const r = b.round;
  const { same } = verdict(b);
  const res = r.timeout
    ? `Час вийшов (${r.maxTicks / TICKS_PER_SECOND} с) - ${r.winner ? `переміг ${sideName(r.winner)}, у нього лишилась більша частка армії` : "нічия"}`
    : r.winner
      ? `Переміг ${sideName(r.winner)}`
      : "Нічия - загинули обидві армії";
  $("check").innerHTML = same
    ? `<span class="ok">${esc(res)}. Бій тік у тік такий самий, як у навчанні (відбиток збігається, ${(r.ticks / TICKS_PER_SECOND).toFixed(1)} с).</span>`
    : `<span class="bad">${esc(res)} у навчанні, але бій на екрані пішов інакше (${b.w.tick} тіків проти ${r.ticks}). Найчастіше причина - не завантажилась картинка юніта або навчання змінило баланс: оновіть сторінку (F5).</span>`;
  updateButtons();
}

function skipToEnd() {
  if (!battle) return;
  if (battle.phase === "placement") startBattle();
  const b = battle;
  const token = loadToken;
  const chunk = () => {
    if (token !== loadToken || battle !== b) return;
    const t0 = performance.now();
    while (!battleOver(b) && performance.now() - t0 < 25) step(b, 1000 / 60);
    if (battleOver(b)) finishBattle();
    else setTimeout(chunk, 0);
  };
  chunk();
}

function render() {
  drawBattle(battle, shared.ctx, shared.canvas, map);
}

function hud() {
  if (!battle) return "";
  const om = battle.w.objectManager;
  const alive = (list) => list.filter((u) => !u.isDead).length;
  const t = battle.phase === "placement" ? "розстановка" : `${(battle.w.tick / TICKS_PER_SECOND).toFixed(1)} с`;
  return `Раунд ${battle.round.round} з ${match.rounds.length} · ${t} · живих: <span style="color:#8fb4ff">${alive(om.objects)}</span> : <span style="color:#ff9a8a">${alive(om.enemyObjects)}</span>`;
}

function frame(ts) {
  const dt = lastTs ? ts - lastTs : 1000 / 60;
  lastTs = ts;
  const b = battle;
  if (b) {
    if (b.phase === "placement") {
      idle(b, dt); // на паузі: лише анімації спокою
      b.placementFor += dt;
      if (b.autoStart && b.placementFor > 1500 / Math.max(1, speed)) startBattle();
    } else if (b.phase === "battle" && !paused) {
      if (step(b, dt, speed)) finishBattle();
    } else if (b.phase === "ended" && !paused) {
      // ще кілька секунд після кінця: догравання анімацій смерті (на результат уже не впливає)
      b.endedFor += dt;
      if (b.w.isRunning && b.endedFor < 3000) idle(b, dt);
      if ($("auto").checked && b.endedFor > 2500 && roundIndex < match.rounds.length - 1) {
        b.endedFor = -Infinity;
        loadRound(roundIndex + 1, true);
      }
    }
  }
  render();
  $("hud").innerHTML = hud();
  requestAnimationFrame(frame);
}

function updateButtons() {
  const b = battle;
  $("start").disabled = !b || b.phase !== "placement";
  $("pause").disabled = !b || b.phase === "placement";
  $("pause").textContent = paused ? "▶ Далі" : "⏸ Пауза";
  $("restart").disabled = !b;
  $("skip").disabled = !b || b.phase === "ended";
  $("next").disabled = !match || roundIndex >= match.rounds.length - 1;
  for (const btn of $("speeds").querySelectorAll("button")) btn.classList.toggle("on", +btn.dataset.s === speed);
}

// ---------- запуск ----------
async function init() {
  $("speeds").innerHTML = SPEEDS.map((s) => `<button data-s="${s}">×${s}</button>`).join(" ");
  for (const btn of $("speeds").querySelectorAll("button"))
    btn.onclick = () => {
      speed = +btn.dataset.s;
      updateButtons();
    };
  $("raceA").onchange = () => fillBots("A");
  $("raceB").onchange = () => fillBots("B");
  $("hallA").onchange = () => fillBots("A");
  $("hallB").onchange = () => fillBots("B");
  $("botA").onchange = () => showBot("A");
  $("botB").onchange = () => showBot("B");
  $("dice").onclick = () => ($("seed").value = 1 + Math.floor(Math.random() * 1e6));
  $("play").onclick = playMatchClick;
  $("refresh").onclick = () => loadBots().catch((e) => setStatus(e.message, "bad"));
  $("start").onclick = startBattle;
  $("pause").onclick = () => {
    paused = !paused;
    updateButtons();
  };
  $("restart").onclick = () => loadRound(roundIndex, false);
  $("skip").onclick = skipToEnd;
  $("next").onclick = () => loadRound(roundIndex + 1, true);
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
    if (e.code === "Space") {
      e.preventDefault();
      if (battle?.phase === "placement") startBattle();
      else if (battle) {
        paused = !paused;
        updateButtons();
      }
    }
  });

  try {
    // спершу боти: сервер готує конфіги гри з балансом навчання, потім гра їх вантажить
    await loadBots();
    shared = await loadShared();
    map = new MapRenderer("default_map.png");
    $("stage").appendChild(shared.canvas);
    $("seed").value = 1 + Math.floor(Math.random() * 1e6);
    setStatus("Виберіть двох ботів і натисніть «Зіграти матч».");
  } catch (e) {
    setStatus(`Не вдалося завантажити: ${e.message}. Чи запущено npm run viewer?`, "bad");
  } finally {
    $("loading").style.display = "none";
  }
  updateButtons();
  requestAnimationFrame(frame);
}

init();
