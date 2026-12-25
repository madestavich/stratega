/**
 * Один бій переглядача (bots/viewer.html): світ гри, старт, кроки з будь-якою швидкістю, відбиток.
 * Без DOM, тож той самий код ганяє і сторінка, і перевірка bots/check-viewer.mjs у Node.
 * Старт і кроки - так само, як startGame / GameManager.loop у грі й runWorld у навчанні.
 */
import { SimWorld } from "../debug/desyncTest.js";
import { advanceSimulation, resetBattleClock, resetUnitsForBattle } from "../game/battleSimulation.js";

export const TICKS_PER_SECOND = 36;
export const MAX_TICKS = 120 * TICKS_PER_SECOND; // як у навчанні: 2 хвилини бою, далі - за часом

/** Відбиток - як у bots/engine.mjs (hashText, digestTick, digestEnd) */
export function hashText(s) {
  let a = 2166136261;
  let b = 3735928559;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b ^ c, 2246822507);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}
function digestTick(d, world) {
  if (d.final !== null) return;
  if (world.tick % 12 === 0) d.trail = hashText(d.trail + world.snapshot());
  if (world.outcome || world.tick >= MAX_TICKS) d.final = hashText(d.trail + world.snapshot());
}

/** Світ гри з арміями раунду (round.armies - формат БД, як їх бачить гра), до старту бою */
export async function createBattle(shared, round) {
  const w = new SimWorld(shared, true);
  await w.load(JSON.parse(JSON.stringify({ p1: round.armies[0], p2: round.armies[1] })));
  // до старту бою цикл гри крутиться на паузі (юніти дихають), як під час розстановки
  w.isBattleInProgress = true;
  return { w, round, phase: "placement", dig: { trail: "", final: null }, finished: false, stopped: false };
}

/** Кадр до старту бою: лише анімації спокою (гра на паузі) */
export function idle(b, dt) {
  advanceSimulation(b.w, dt);
}

export function startBattle(b) {
  if (b.phase !== "placement") return;
  const w = b.w;
  resetBattleClock(w);
  w.isPaused = false;
  resetUnitsForBattle(w.objectManager);
  w.spellManager.startBattle();
  w.perkSystem.startBattle();
  w.afterTick = () => {
    // тіки, дораховані в тому ж кадрі після кінця бою, на результат уже не впливають
    if (b.finished) return;
    if (w.outcome) b.finished = true;
    w.tick++;
    digestTick(b.dig, w);
    if (w.tick >= MAX_TICKS) {
      b.stopped = true;
      w.isRunning = false;
    }
  };
  b.phase = "battle";
}

export const isOver = (b) => b.finished || b.stopped;

/** Кадр бою: dt мс реального часу, помножені на швидкість перегляду (гра сама обрізає довгий кадр) */
export function step(b, dt, speed = 1) {
  if (b.phase !== "battle" || isOver(b)) return isOver(b);
  advanceSimulation(b.w, dt * speed);
  return isOver(b);
}

/** Чи збігся бій на екрані з боєм навчання */
export function verdict(b) {
  const digest = b.dig.final ?? hashText(b.dig.trail + b.w.snapshot());
  return { digest, ticks: b.w.tick, same: digest === b.round.digest && b.w.tick === b.round.ticks };
}

/** Кадр, як render() у GameManager: фон карти, юніти й снаряди, магія героїв */
export function render(b, ctx, canvas, map) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  map?.renderBackground(ctx, canvas.width, canvas.height);
  if (!b) return;
  b.w.objectManager.renderAll();
  if (b.w.isBattleInProgress && b.w.spellManager) b.w.spellManager.render(ctx);
}
