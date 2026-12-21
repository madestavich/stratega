/**
 * Крок симуляції бою - спільний для гри (GameManager.loop) і тесту розсинхрону
 * (debug/desync_test.html), щоб тест ганяв саме той код, що й гра.
 *
 * Усе, що впливає на бій, рахується тільки в тіках (36 на секунду), а не від реального часу:
 * тоді результат не залежить від FPS пристрою.
 *
 * sim - об'єкт зі станом циклу (GameManager або світ тесту):
 *   moveTimeStep, fixedTimeStep, moveAccumulator, animationTickCounter,
 *   isRunning, isPaused, isBattleInProgress, battleEndProcessing, debugMode,
 *   objectManager, actionManager, spellManager, checkBattleEndDeterministic(),
 *   afterTick(isAnimationTick) - необов'язковий, викликається після кожного тіку бою (тест).
 */

import { battleLogger } from "./battleLogger.js";

/** Обробляє deltaTime мс реального часу: стільки тіків бою (36 FPS), скільки в них вміщається */
export function advanceSimulation(sim, deltaTime) {
  // Clamp deltaTime to prevent spiral of death and ensure determinism
  const maxDelta = 200; // Max 200ms (~5 FPS minimum)
  if (deltaTime > maxDelta) deltaTime = maxDelta;

  sim.moveAccumulator += deltaTime;

  // Цикл для РУХУ та АНІМАЦІЙ (36 FPS, анімації кожен 3-й тік = 12 FPS)
  while (sim.moveAccumulator >= sim.moveTimeStep) {
    // Check if this is an animation tick (every 3rd tick)
    const isAnimationTick = sim.animationTickCounter % 3 === 0;

    // Update animations every 3rd tick (12 FPS) - ALWAYS, even when paused
    if (isAnimationTick) {
      const allObjects = [...sim.objectManager.objects, ...sim.objectManager.enemyObjects];
      // Sort for deterministic animation order
      allObjects.sort((a, b) => a.id - b.id);
      for (const obj of allObjects) {
        if (obj.animator && !obj.animator.hasFinished) {
          obj.animator.nextFrame();
        }
      }
    }
    sim.animationTickCounter++;

    if (!sim.isPaused) {
      // Log tick state for determinism debugging (only in debug mode)
      if (sim.debugMode) {
        battleLogger.logTick(sim, isAnimationTick);
      }

      // Магія героїв - детерміновано, лише на анімаційних тіках бою
      if (isAnimationTick && sim.isBattleInProgress && sim.spellManager) {
        sim.spellManager.update();
      }
      // Перки істот (регенерація, отрута, розгін для таранного удару) - теж на анімаційних тіках
      if (isAnimationTick && sim.isBattleInProgress && sim.perkSystem) {
        sim.perkSystem.update();
      }

      // Pass isAnimationTick to actionManager so attacks only process on animation frames
      sim.actionManager.update(sim.moveTimeStep, isAnimationTick);
      sim.objectManager.updateParticles(sim.moveTimeStep);
      sim.objectManager.updateGridWithAllObjects();

      // Нові смерті: відродження Фенікса планується до перевірки кінця бою
      if (sim.isBattleInProgress && sim.perkSystem) {
        sim.perkSystem.resolveDeaths();
      }

      // Check battle end deterministically every tick (instead of async setInterval)
      if (sim.isBattleInProgress && !sim.battleEndProcessing) {
        sim.checkBattleEndDeterministic();
      }

      // Оновлення юнітів (ще один кадр анімації, висота) і ефектів - раз на 3 тіки, у кінці
      // тіку перед анімаційним (там, де воно й було при рівних 60 FPS). Раніше воно йшло окремим
      // циклом від реального часу, і на повільному пристрої кадр атаки зсувався на інший тік -
      // бій розходився між гравцями.
      if (sim.animationTickCounter % 3 === 0) {
        sim.objectManager.updateAll(sim.fixedTimeStep);
      }
      if (sim.afterTick) sim.afterTick(isAnimationTick);
    }
    sim.moveAccumulator -= sim.moveTimeStep;
    if (!sim.isRunning) break;
  }
}

/**
 * Старт бою: лічильники тіків і кадри анімацій юнітів з нуля. Викликати в момент зняття
 * паузи - після всіх мережевих очікувань, бо цикл крутить анімаційні тіки й на паузі.
 */
export function resetBattleClock(sim) {
  sim.animationTickCounter = 0;
  sim.moveAccumulator = 0;
  for (const unit of [...sim.objectManager.objects, ...sim.objectManager.enemyObjects]) {
    const animations = unit.animator?.activeSpritesheet?.animations;
    if (!animations) continue;
    unit.animator.restartAnimation(animations.idle ? "idle" : Object.keys(animations)[0]);
  }
}

/** Стан атаки й постріли всіх юнітів на початок бою */
export function resetUnitsForBattle(objectManager) {
  for (const unit of [...objectManager.objects, ...objectManager.enemyObjects]) {
    unit.attackCooldown = 0;
    unit.isAttacking = false;
    unit.attackTarget = null;
    unit.attackDamageDealt = false;

    if (unit.isRanged && unit.maxShots !== null) {
      unit.refillShots();
    }
  }
}

/**
 * Результат бою, якщо він закінчився: поки летять снаряди - не закінчився.
 * null - бій триває; { winnerId: "current_player" | "other_player" | null, ... } - кінець
 * (null winnerId - знищені обидві сторони).
 */
export function battleOutcome(objectManager) {
  if (objectManager.particles.length > 0) return null;
  // Фенікс, що ось-ось відродиться, ще в бою
  const inBattle = (obj) => !obj.isDead || obj._reviveAt !== undefined;
  const playerUnits = objectManager.objects.filter(inBattle);
  const enemyUnits = objectManager.enemyObjects.filter(inBattle);
  if (playerUnits.length > 0 && enemyUnits.length > 0) return null;
  let winnerId = null;
  if (playerUnits.length > 0) winnerId = "current_player";
  else if (enemyUnits.length > 0) winnerId = "other_player";
  return { winnerId, playerAlive: playerUnits.length, enemyAlive: enemyUnits.length };
}
