import { attackDefenseMultiplier } from "../combat.js";
import { MoveAction } from "../../import.js";
import { Particle } from "../../import.js"; // Add this import
import { battleLogger } from "../../game/battleLogger.js";

export class AttackAction {
  constructor(objectManager) {
    this.objectManager = objectManager;
    this.moveAction = new MoveAction();
  }

  // Get all objects (player and enemy) in one array, sorted by id for deterministic order.
  // Під час тіку ActionManager дає готовий відсортований список (склад армій у тіку не змінюється).
  getAllObjects() {
    if (this.tickObjects) return this.tickObjects;
    return [
      ...this.objectManager.objects,
      ...this.objectManager.enemyObjects,
    ].sort((a, b) => a.id - b.id);
  }

  canExecute(gameObject) {
    if (gameObject.isDead) {
      return false;
    }

    // Юніт не може атакувати поки телепортується
    if (gameObject.isTeleporting) {
      return false;
    }

    // Якщо юніт має групову ціль руху і "move" має вищий пріоритет ніж "attack",
    // він повинен ігнорувати атаку і продовжувати рух до цілі групи
    // (крім випадку коли він вже атакує - тоді завершуємо атаку)
    if (gameObject.groupMoveTarget && !gameObject.isAttacking) {
      const priorities = gameObject.actionPriorities || [];
      const moveIndex = priorities.indexOf("move");
      const attackIndex = priorities.indexOf("attack");

      // Якщо move є в пріоритетах і має вищий пріоритет (менший індекс) ніж attack
      if (moveIndex !== -1 && (attackIndex === -1 || moveIndex < attackIndex)) {
        // Юніт рухається до групової цілі - не атакувати
        return false;
      }
    }

    // Check if unit is already attacking
    if (gameObject.isAttacking) {
      const animator = gameObject.animator;
      const animName = animator.activeAnimation.name;

      // Перевіряємо чи анімація атаки вже встановлена
      const isAttackAnimation =
        animName === "attack" || animName === "range_attack";

      // Перевіряємо чи анімація атаки існує в конфігурації
      const hasAttackAnimation = gameObject.isRangedAttack
        ? animator.activeSpritesheet?.animations?.range_attack ||
          animator.activeSpritesheet?.animations?.attack
        : animator.activeSpritesheet?.animations?.attack;

      // Якщо анімації атаки немає взагалі - одразу дозволяємо execute
      if (!hasAttackAnimation) {
        return true;
      }

      // Якщо анімація НЕ атаки - встановлюємо її
      if (!isAttackAnimation) {
        if (
          gameObject.isRangedAttack &&
          animator.activeSpritesheet.animations.range_attack
        ) {
          animator.setAnimation("range_attack", false);
        } else {
          animator.setAnimation("attack", false);
        }
        return false;
      }

      const isLastFrame =
        animator.frameIndex === animator.activeAnimation.frames.length - 1;

      // ВИПРАВЛЕННЯ: Якщо ціль атаки мертва або відсутня, примусово завершуємо атаку
      if (!gameObject.attackTarget || gameObject.attackTarget.isDead) {
        // Скидаємо стан атаки
        gameObject.isAttacking = false;
        gameObject.isRangedAttack = false;
        gameObject.attackTarget = null;
        gameObject.attackDamageDealt = false;

        // Встановлюємо кулдаун щоб не атакувати одразу нову ціль
        gameObject.attackCooldown = gameObject.attackSpeed * 1000;

        // Встановлюємо анімацію idle
        if (
          gameObject.animator &&
          gameObject.animator.activeAnimation.name !== "idle"
        ) {
          gameObject.animator.setAnimation("idle", true);
        }

        return false; // Завершуємо атаку достроково
      }

      // Only allow execute if on last frame AND damage not yet dealt
      return isLastFrame && !gameObject.attackDamageDealt;
    }

    // Check if attack is on cooldown
    if (gameObject.attackCooldown && gameObject.attackCooldown > 0) {
      return false;
    }

    // Check if current target is dead and reset if needed
    if (gameObject.attackTarget && gameObject.attackTarget.isDead) {
      gameObject.attackTarget = null;
      this.moveAction.cancelMovement(gameObject);
    }

    // Find nearest enemy
    const nearestEnemy = this.findNearestEnemy(gameObject);

    if (!nearestEnemy) {
      // No enemies found at all
      gameObject.attackTarget = null;
      gameObject.moveTarget = null;
      return false;
    }

    // Check if we need to switch to a different target
    if (gameObject.attackTarget && gameObject.attackTarget !== nearestEnemy) {
      // Target changed, cancel current movement but keep animation if moving
      this.moveAction.cancelMovement(gameObject, gameObject.isMoving);
      gameObject.attackTarget = nearestEnemy;
      gameObject.moveTarget = null; // Will be set below
    }

    // Update move target if current target has moved (e.g. teleported)
    if (
      gameObject.attackTarget &&
      gameObject.moveTarget &&
      (gameObject.moveTarget.col !== gameObject.attackTarget.gridCol ||
        gameObject.moveTarget.row !== gameObject.attackTarget.gridRow)
    ) {
      // Скидаємо шлях щоб перерахувати до нової позиції
      gameObject.currentPath = null;
      gameObject.moveTarget = {
        col: gameObject.attackTarget.gridCol,
        row: gameObject.attackTarget.gridRow,
      };
    }

    // Calculate distance to nearest enemy
    const distanceToNearest = this.getMinDistanceBetweenObjects(
      gameObject,
      nearestEnemy
    );

    // Check if enemy is in melee range first
    if (this.isEnemyInRange(gameObject, nearestEnemy)) {
      // Enemy in melee range - set as attack target
      gameObject.attackTarget = nearestEnemy;
      gameObject.isRangedAttack = false;
      return true;
    }

    // Check if unit is ranged and no enemies are within minRangeDistance
    if (gameObject.isRanged && gameObject.canShootRanged()) {
      // Find enemy in range attack distance
      const rangedTarget = this.findRangedTarget(gameObject);

      // Check if there are any enemies too close for ranged attack
      const tooCloseEnemies = this.findEnemiesCloserThan(
        gameObject,
        gameObject.minRangeDistance
      );

      if (rangedTarget && !tooCloseEnemies) {
        // Enemy in ranged attack distance and no enemies too close - set as attack target
        gameObject.attackTarget = rangedTarget;
        gameObject.isRangedAttack = true;
        return true;
      }
    }

    // If we got here, no valid attack is possible right now
    // Set nearest enemy as move target
    gameObject.attackTarget = nearestEnemy;
    gameObject.moveTarget = {
      col: nearestEnemy.gridCol,
      row: nearestEnemy.gridRow,
    };
    return false;
  }

  execute(gameObject) {
    // If attacking and on last frame
    if (gameObject.isAttacking) {
      const animator = gameObject.animator;

      // Перевіряємо чи анімація атаки існує в конфігурації
      const hasAttackAnimation = gameObject.isRangedAttack
        ? animator.activeSpritesheet?.animations?.range_attack ||
          animator.activeSpritesheet?.animations?.attack
        : animator.activeSpritesheet?.animations?.attack;

      // Перевіряємо чи анімація атаки вже встановлена
      const isAttackAnimation =
        animator.activeAnimation.name === "attack" ||
        animator.activeAnimation.name === "range_attack";

      // Якщо анімації немає - виконуємо атаку одразу без перевірки кадрів
      const shouldExecuteImmediately = !hasAttackAnimation;

      // Якщо анімація ще не атаки і анімація існує - чекаємо
      if (!isAttackAnimation && hasAttackAnimation) {
        return false;
      }

      const isLastFrame = hasAttackAnimation
        ? animator.frameIndex === animator.activeAnimation.frames.length - 1
        : true;

      // Deal damage only once per attack (prevent multiple damage on same animation frame)
      if (isLastFrame && !gameObject.attackDamageDealt) {
        gameObject.attackDamageDealt = true;

        // Check if target died during our attack animation (killed by another unit)
        if (!gameObject.attackTarget || gameObject.attackTarget.isDead) {
          // Target is gone, just finish the attack without dealing damage
          gameObject.isAttacking = false;
          gameObject.isRangedAttack = false;
          gameObject.attackDamageDealt = false;
          gameObject.attackTarget = null;
          gameObject.attackCooldown = gameObject.attackSpeed * 1000;
          gameObject.animator.setAnimation("idle", true);
          return true;
        }

        // Always update lookDirection before attack
        if (gameObject.attackTarget) {
          this.setLookDirection(gameObject, gameObject.attackTarget);
        }
        // For ranged attack, spawn a projectile
        if (gameObject.isRangedAttack && gameObject.attackTarget) {
          this.spawnProjectile(gameObject, gameObject.attackTarget);
          // Витрачаємо постріл
          gameObject.useShot();
        } else {
          // For melee attack, deal damage directly
          const meleeTarget = gameObject.attackTarget;
          this.dealDamage(gameObject, meleeTarget);
          // Подвійна атака (Хрестоносець, Вовк-рейдер): другий удар тієї ж атаки
          const strikes = this.objectManager?.perks?.strikes(gameObject, false) || 1;
          for (let i = 1; i < strikes && meleeTarget && !meleeTarget.isDead; i++) {
            this.dealDamage(gameObject, meleeTarget);
          }

          // ПРИКЛАД: Створення ефекту попадання при melee атаці
          // if (this.objectManager.effectManager) {
          //   const hitEffectConfig = {
          //     "hit_effect": {
          //       "imagePath": "sprites/effects/hit.png",
          //       "animations": {
          //         "hit": { "frames": [/* frames */] }
          //       }
          //     }
          //   };
          //   this.objectManager.effectManager.createEffectOnUnit(
          //     gameObject.attackTarget,
          //     hitEffectConfig,
          //     {
          //       attachmentPoint: 'center',
          //       zMode: 'over',
          //       autoRemove: true
          //     }
          //   );
          // }

          // Check for area attack
          if (gameObject.areaAttack && gameObject.areaAttackParameters) {
            const areaTargets = this.getAreaAttackTargets(
              gameObject,
              gameObject.attackTarget
            );

            areaTargets.forEach((targetInfo) => {
              this.dealDamage(
                gameObject,
                targetInfo.target,
                targetInfo.damageMultiplier
              );
            });
          }
        }

        // Clear debug AoE visualization after attack
        if (window.gameManager && window.gameManager.debugManager) {
          window.gameManager.debugManager.clearAoECells();
        }

        // Reset attack state
        gameObject.isAttacking = false;
        gameObject.isRangedAttack = false;
        gameObject.attackDamageDealt = false; // Reset for next attack
        // Set attack cooldown
        gameObject.attackCooldown = gameObject.attackSpeed * 1000;
        // Set animation back to idle after attack (only if attack animation was played)
        if (hasAttackAnimation) {
          gameObject.animator.setAnimation("idle", true);
        }

        return true;
      }
    }

    // Start a new attack
    if (
      !gameObject.isAttacking &&
      gameObject.attackTarget &&
      !gameObject.attackTarget.isDead
    ) {
      gameObject.isAttacking = true;
      gameObject.attackDamageDealt = false;
      // Анімація встановлюється в canExecute

      // Log attack start for determinism debugging
      battleLogger.logAttackStart(gameObject, gameObject.attackTarget);

      // ПРИКЛАД: Створення ефекту початку атаки
      // if (this.objectManager.effectManager) {
      //   const attackStartEffectConfig = {
      //     "attack_glow": {
      //       "imagePath": "sprites/effects/attack_glow.png",
      //       "animations": {
      //         "glow": { "frames": [/* frames */] }
      //       }
      //     }
      //   };
      //   this.objectManager.effectManager.createEffectOnUnit(
      //     gameObject,
      //     attackStartEffectConfig,
      //     {
      //       attachmentPoint: 'center',
      //       zMode: 'under',
      //       autoRemove: true
      //     }
      //   );
      // }

      // Debug: visualize AoE cells if in debug mode and has area attack (melee only)
      if (
        window.gameManager &&
        window.gameManager.debugManager &&
        window.gameManager.debugManager.isLayerEnabled("aoeCells") &&
        !gameObject.isRangedAttack &&
        gameObject.areaAttack &&
        gameObject.areaAttackParameters
      ) {
        this.setLookDirection(gameObject, gameObject.attackTarget);
        const areaCells = this.calculateAreaPattern(
          gameObject.attackTarget,
          gameObject,
          gameObject.areaAttackParameters.pattern || "adjacent",
          gameObject.areaAttackParameters.range || {}
        );
        window.gameManager.debugManager.setAoECells(areaCells);
      }

      // Ranged AoE visualization is now handled in particle.js when projectile hits

      // Анімація буде встановлена в canExecute при наступному виклику
      return true;
    }

    return false;
  }

  /**
   * Calculate AoE cells for ranged attack projectile impact
   * @param {number} centerCol - center column of impact
   * @param {number} centerRow - center row of impact
   * @param {number} radius - AoE radius
   * @returns {Array} array of cells within the AoE
   */
  calculateRangedAoECells(centerCol, centerRow, radius) {
    const cells = [];
    const gridManager = this.objectManager.gridManager;

    for (let dCol = -radius; dCol <= radius; dCol++) {
      for (let dRow = -radius; dRow <= radius; dRow++) {
        // Check if this cell is within the circle (using Euclidean distance)
        const distance = Math.sqrt(dCol * dCol + dRow * dRow);
        if (distance <= radius) {
          const col = centerCol + dCol;
          const row = centerRow + dRow;

          // Make sure cell is within grid bounds
          if (
            col >= 0 &&
            col < gridManager.cols &&
            row >= 0 &&
            row < gridManager.rows
          ) {
            cells.push({ col, row });
          }
        }
      }
    }

    return cells;
  }

  // Method to spawn a projectile
  spawnProjectile(gameObject, target) {
    // Get the current frame
    const currentFrame = gameObject.animator.activeFrame;

    // Calculate the bullet starting position
    let bulletX, bulletY;

    if (currentFrame.bulletPoint) {
      let bulletPointX = currentFrame.bulletPoint.x;
      const isFlipped = gameObject.isSpriteFlippedHorizontally();

      // Якщо спрайт відзеркалений, рахуємо офсет з урахуванням ширини кадру
      if (isFlipped) {
        bulletPointX =
          currentFrame.bulletPoint.x -
          currentFrame.width +
          (currentFrame.x + currentFrame.width - bulletPointX);
      }

      const bulletOffsetX = bulletPointX - currentFrame.frameCenter.x;
      const bulletOffsetY =
        currentFrame.bulletPoint.y - currentFrame.frameCenter.y;

      // Calculate the final world position
      bulletX = gameObject.x + bulletOffsetX;
      bulletY = gameObject.y + bulletOffsetY;
    } else {
      // Fallback to object center if no bullet point defined
      bulletX = gameObject.x;
      bulletY = gameObject.y;
    }

    // Calculate moveVector towards target
    const dx = target.x - bulletX;
    const dy = target.y - bulletY;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    const moveVector = { dx: dx / distance, dy: dy / distance };

    // Ensure bulletConfig has moveSpeed and damage
    const bulletConfig = Object.assign({}, gameObject.bulletConfig);
    bulletConfig.moveVector = moveVector;
    bulletConfig.damage =
      gameObject.bulletConfig && gameObject.bulletConfig.bulletDamage
        ? gameObject.bulletConfig.bulletDamage
        : gameObject.attackDamage || 10;
    bulletConfig.attack = gameObject.attack || 0; // атака стрільця проти захисту цілі
    bulletConfig.source = gameObject; // стрілець - для перків (ненависть, отрута...)

    // Снаряд з окремого спрайту (у покращених стрільців без кадру bullet - чарівна стріла тощо)
    const bulletSprite = gameObject.bulletConfig?.bulletSprite;
    const bulletSpriteConfig =
      (bulletSprite && this.objectManager?.configLoader?.getConfig(bulletSprite)) || gameObject.spriteConfig;

    // Create a particle
    const particle = new Particle(
      gameObject.ctx,
      bulletSpriteConfig,
      bulletConfig,
      bulletX,
      bulletY,
      target,
      gameObject.gridManager,
      this.objectManager,
      gameObject.team
    );

    // Adjust the target Y position to aim at the center of the target
    // Get target's current frame to determine its height
    const targetFrame = target.animator.activeFrame;
    const targetHeight = targetFrame.height;
    particle.targetY = target.y - targetHeight / 2;

    // Recalculate trajectory with the new target Y
    particle.totalDistance = Math.sqrt(
      Math.pow(particle.targetX - particle.startX, 2) +
        Math.pow(particle.targetY - particle.startY, 2)
    );
    // Update initial distance for consistent progress calculation
    particle.initialTotalDistance = particle.totalDistance;

    // Add the particle to the object manager with deterministic ID
    this.objectManager.addParticle(particle);
  }

  // New helper method to find enemies closer than a specified distance
  findEnemiesCloserThan(gameObject, maxDistance) {
    for (const obj of this.getAllObjects()) {
      // Skip if dead, no team, or same team
      if (obj.isDead || !obj.team || !this.isHostile(gameObject, obj)) {
        continue;
      }
      const distance = this.getMinDistanceBetweenObjects(gameObject, obj);
      if (distance < maxDistance) {
        return true;
      }
    }
    return false;
  }

  // Find a target for ranged attack
  findRangedTarget(gameObject) {
    let bestTarget = null;
    let bestScore = Infinity; // Lower score is better
    for (const obj of this.getAllObjects()) {
      // Skip if dead, no team, or same team
      if (obj.isDead || !obj.team || !this.isHostile(gameObject, obj)) {
        continue;
      }
      const distance = this.getMinDistanceBetweenObjects(gameObject, obj);
      if (
        distance >= gameObject.minRangeDistance &&
        distance <= gameObject.maxRangeDistance
      ) {
        const dx = obj.gridCol - gameObject.gridCol;
        const dy = obj.gridRow - gameObject.gridRow;
        let score = distance * 10;
        if (dx === 0 || dy === 0) {
          score -= 50;
        } else if (Math.abs(dx) === Math.abs(dy)) {
          score -= 25;
        }
        if (
          score < bestScore ||
          (score === bestScore && obj.id < bestTarget.id)
        ) {
          bestScore = score;
          bestTarget = obj;
        }
      }
    }
    return bestTarget;
  }

  // Update method to be called from ActionManager's update
  update(gameObject, deltaTime) {
    if (gameObject.isDead) {
      return false;
    }
    // Зменшуємо час перезарядки атаки, якщо він є
    if (gameObject.attackCooldown && gameObject.attackCooldown > 0) {
      gameObject.attackCooldown -= deltaTime;
    }

    // Оновлюємо ціль атаки, якщо об'єкт не атакує в даний момент
    if (!gameObject.isAttacking && !gameObject.isDead) {
      this.updateAttackTarget(gameObject);
    }
  }

  /** Чи може юніт бити цього: ворог, а під Берсерком - будь-хто, крім себе */
  isHostile(gameObject, obj) {
    if (obj === gameObject) return false;
    return obj.team !== gameObject.team || !!gameObject.berserk;
  }

  findNearestEnemy(gameObject) {
    let nearestEnemy = null;
    let minDistance = Infinity;
    let minManhattan = Infinity;

    for (const obj of this.getAllObjects()) {
      // Skip if dead, no team, or same team
      if (obj.isDead || !obj.team || !this.isHostile(gameObject, obj)) {
        continue;
      }
      const distance = this.getMinDistanceBetweenObjects(gameObject, obj);

      // Calculate Manhattan distance as tiebreaker (prefer straight lines)
      const dx = Math.abs(obj.gridCol - gameObject.gridCol);
      const dy = Math.abs(obj.gridRow - gameObject.gridRow);
      const manhattanDist = dx + dy;

      // Prefer enemies that are closer, or at same distance but in straight line, or by id
      if (
        distance < minDistance ||
        (distance === minDistance && manhattanDist < minManhattan) ||
        (distance === minDistance &&
          manhattanDist === minManhattan &&
          obj.id < nearestEnemy?.id)
      ) {
        minDistance = distance;
        minManhattan = manhattanDist;
        nearestEnemy = obj;
      }
    }
    return nearestEnemy;
  }

  /**
   * Найменша відстань Чебишева між клітинками двох юнітів. Юніт займає прямокутник клітинок,
   * тому мінімум по всіх парах клітинок = max(проміжок по стовпцях, проміжок по рядках).
   */
  getMinDistanceBetweenObjects(object1, object2) {
    const w1 = object1.gridWidth;
    const h1 = object1.gridHeight;
    const w2 = object2.gridWidth;
    const h2 = object2.gridHeight;
    if (!(w1 >= 1 && h1 >= 1 && w2 >= 1 && h2 >= 1)) return Infinity;
    const dir1 = object1.expansionDirection;
    const dir2 = object2.expansionDirection;
    const minCol1 = dir1 === "bottomLeft" || dir1 === "topLeft" ? object1.gridCol - (w1 - 1) : object1.gridCol;
    const minRow1 = dir1 === "topRight" || dir1 === "topLeft" ? object1.gridRow - (h1 - 1) : object1.gridRow;
    const minCol2 = dir2 === "bottomLeft" || dir2 === "topLeft" ? object2.gridCol - (w2 - 1) : object2.gridCol;
    const minRow2 = dir2 === "topRight" || dir2 === "topLeft" ? object2.gridRow - (h2 - 1) : object2.gridRow;
    const gapCol = Math.max(0, minCol1 - (minCol2 + w2 - 1), minCol2 - (minCol1 + w1 - 1));
    const gapRow = Math.max(0, minRow1 - (minRow2 + h2 - 1), minRow2 - (minRow1 + h1 - 1));
    return Math.max(gapCol, gapRow);
  }

  isEnemyInRange(attacker, target) {
    const attackRange = attacker.attackRange || 1;
    const distance = this.getMinDistanceBetweenObjects(attacker, target);
    return distance <= attackRange;
  }

  calculateDistance(col1, row1, col2, row2) {
    // Use Chebyshev distance for grid-based movement with diagonals
    return Math.max(Math.abs(col1 - col2), Math.abs(row1 - row2));
  }

  setLookDirection(gameObject, target) {
    // Calculate direction vector
    const dx = target.gridCol - gameObject.gridCol;
    const dy = target.gridRow - gameObject.gridRow;

    // Normalize to -1, 0, or 1 while preserving direction
    const dirX = dx === 0 ? 0 : dx > 0 ? 1 : -1;
    const dirY = dy === 0 ? 0 : dy > 0 ? 1 : -1;

    // Set look direction including diagonals
    gameObject.lookDirection = { dx: dirX, dy: dirY };
  }

  dealDamage(attacker, target, damageMultiplier = 1) {
    // Skip if no target or target is already dead
    if (!target || target.isDead || target.health === undefined) {
      return;
    }

    // Apply damage
    const baseDamage = attacker.attackDamage || 10;
    // Захист цілі (герой, Бронювання, Кам'яна шкіра, Щит) і перки нападника.
    // Закляття й ефекти перків рахують свою шкоду самі.
    const perks = attacker.isSpell ? null : this.objectManager?.perks;
    const targetDefense = perks ? perks.effectiveDefense(attacker, target) : target.defense;
    const defense = attacker.isSpell
      ? 1
      : attackDefenseMultiplier(attacker.attack, targetDefense) *
        (target.damageTaken ?? 1) *
        (target.meleeDamageTaken ?? 1);
    const perkMultiplier = perks ? perks.hitMultiplier(attacker, target) : 1;
    let damage = baseDamage * damageMultiplier * defense * perkMultiplier;
    // Двійник (Клон) зникає від будь-якої шкоди
    if (target.isClone && damage > 0) damage = Math.max(damage, target.health);
    const healthBefore = target.health;
    target.health -= damage;

    // Log damage for determinism debugging
    battleLogger.logDamage(
      attacker,
      target,
      damage,
      healthBefore,
      target.health
    );

    if (damageMultiplier !== 1) {
      console.log(
        "[AREA DAMAGE]",
        attacker.name,
        "hit",
        target.name,
        "for",
        damage,
        "(x" + damageMultiplier + ")",
        "HP left:",
        target.health
      );
    }

    // Vampirism: heal attacker if enabled
    if (attacker.vampirism && attacker.vampirismPercent > 0) {
      const healAmount = (damage * attacker.vampirismPercent) / 100;
      attacker.health = Math.min(
        attacker.health + healAmount,
        attacker.maxHealth
      );

      // Показуємо ефект зцілення на атакуючому
      if (this.objectManager.effectManager) {
        this.objectManager.effectManager.createEffectOnUnit(
          attacker,
          "healing"
        );
      }
    }

    if (target.health > 0 && target.onDamaged) target.onDamaged();

    // Перки: ефекти на ціль (прокляття, скам'яніння...) і вогняний щит цілі
    if (perks) perks.afterHit(attacker, target, damage, true);

    // Check if target is defeated
    if (target.health <= 0 && !target.isDead) {
      // Set the isDead flag
      target.isDead = true;
      target.canAct = false;
      attacker.isAttacking = false;

      // Reset all active states on the dying target
      // This prevents the death animation from being overwritten by idle
      target.isAttacking = false;
      target.isRangedAttack = false;
      target.attackTarget = null;
      target.attackDamageDealt = false;
      target.isMoving = false;
      target.isTeleporting = false;
      target.teleportState = null;
      target.teleportTarget = null;
      target.moveTarget = null;
      target.currentPath = null;

      // Log death for determinism debugging
      battleLogger.logDeath(target, attacker);

      // Play death animation if available
      if (
        target.animator &&
        target.animator.activeSpritesheet.animations.death
      ) {
        target.animator.setAnimation("death", false);
      }
    }
  }

  // Get secondary targets for area attack
  getAreaAttackTargets(attacker, primaryTarget) {
    if (!attacker.areaAttackParameters || !primaryTarget) {
      return [];
    }

    const params = attacker.areaAttackParameters;
    const pattern = params.pattern || "adjacent";
    const damageMultiplier = params.damageMultiplier || 0.5;

    // Calculate area coordinates based on pattern
    const areaCells = this.calculateAreaPattern(
      primaryTarget,
      attacker,
      pattern,
      params.range || {}
    );

    // Find targets in those cells
    const targets = this.findTargetsInCells(
      areaCells,
      attacker.team,
      primaryTarget
    );

    // Return targets with damage multiplier
    return targets.map((target) => ({
      target: target,
      damageMultiplier: damageMultiplier,
    }));
  }

  // Calculate area attack pattern coordinates
  calculateAreaPattern(primaryTarget, attacker, pattern, range) {
    const cells = [];
    const targetCol = primaryTarget.gridCol;
    const targetRow = primaryTarget.gridRow;
    const lookDir = attacker.lookDirection || { dx: 1, dy: 0 };

    switch (pattern) {
      case "line":
        // Attack in a straight line in the direction of lookDirection
        const horizontalRange = range.horizontal || 1;

        for (let i = 1; i <= horizontalRange; i++) {
          cells.push({
            col: targetCol + lookDir.dx * i,
            row: targetRow + lookDir.dy * i,
          });
        }
        break;

      case "triangle":
        // Triangle/cone pattern - filled triangle shape
        const hRange = range.horizontal || 1;

        // Діагональна атака (обидві координати ненульові)
        if (lookDir.dx !== 0 && lookDir.dy !== 0) {
          // Діагональний трикутник - заповнений трикутник
          for (let depth = 1; depth <= hRange; depth++) {
            // Для кожного depth перебираємо всі можливі комбінації
            for (let dx = 1; dx <= depth; dx++) {
              for (let dy = 1; dy <= depth; dy++) {
                // Додаємо клітинку якщо вона в межах трикутника
                if (dx + dy <= depth + 1) {
                  cells.push({
                    col: targetCol + lookDir.dx * dx,
                    row: targetRow + lookDir.dy * dy,
                  });
                }
              }
            }
          }
        } else {
          // Горизонтальна або вертикальна атака
          for (let depth = 1; depth <= hRange; depth++) {
            if (Math.abs(lookDir.dx) > Math.abs(lookDir.dy)) {
              // Горизонтальний конус
              // depth=1: 1 клітинка (width=0)
              // depth=2: 3 клітинки (width=-1,0,1)
              // depth=3: 5 клітинок (width=-2,-1,0,1,2)
              for (let width = -(depth - 1); width <= depth - 1; width++) {
                cells.push({
                  col: targetCol + lookDir.dx * depth,
                  row: targetRow + width,
                });
              }
            } else {
              // Вертикальний конус
              for (let width = -(depth - 1); width <= depth - 1; width++) {
                cells.push({
                  col: targetCol + width,
                  row: targetRow + lookDir.dy * depth,
                });
              }
            }
          }
        }
        break;
      case "adjacent":
        // All cells adjacent to target
        const adjRange = range.horizontal || 1;
        for (let dc = -adjRange; dc <= adjRange; dc++) {
          for (let dr = -adjRange; dr <= adjRange; dr++) {
            if (dc === 0 && dr === 0) continue; // Skip target cell
            cells.push({ col: targetCol + dc, row: targetRow + dr });
          }
        }
        break;

      case "custom":
        // Custom offsets from parameters
        if (params.customOffsets && Array.isArray(params.customOffsets)) {
          params.customOffsets.forEach((offset) => {
            cells.push({
              col: targetCol + offset.col,
              row: targetRow + offset.row,
            });
          });
        }
        break;

      default:
        // Default to adjacent
        cells.push(
          { col: targetCol + 1, row: targetRow },
          { col: targetCol - 1, row: targetRow },
          { col: targetCol, row: targetRow + 1 },
          { col: targetCol, row: targetRow - 1 }
        );
    }

    return cells;
  }

  // Find enemy targets in specified cells
  findTargetsInCells(cells, attackerTeam, excludeTarget) {
    const targets = [];
    const allObjects = this.getAllObjects();

    cells.forEach((cell) => {
      allObjects.forEach((obj) => {
        // Skip if same object as excluded target
        if (excludeTarget && obj === excludeTarget) {
          return;
        }

        // Skip if dead, no team, or same team
        if (obj.isDead || !obj.team || obj.team === attackerTeam) {
          return;
        }

        // Check if object occupies this cell
        if (this.objectOccupiesCell(obj, cell.col, cell.row)) {
          // Avoid duplicates
          if (!targets.includes(obj)) {
            targets.push(obj);
          }
        }
      });
    });

    return targets;
  }

  // Check if object occupies a specific cell
  objectOccupiesCell(obj, col, row) {
    for (let c = 0; c < obj.gridWidth; c++) {
      for (let r = 0; r < obj.gridHeight; r++) {
        let cellCol, cellRow;

        switch (obj.expansionDirection) {
          case "bottomRight":
            cellCol = obj.gridCol + c;
            cellRow = obj.gridRow + r;
            break;
          case "topRight":
            cellCol = obj.gridCol + c;
            cellRow = obj.gridRow - r;
            break;
          case "bottomLeft":
            cellCol = obj.gridCol - c;
            cellRow = obj.gridRow + r;
            break;
          case "topLeft":
            cellCol = obj.gridCol - c;
            cellRow = obj.gridRow - r;
            break;
          default:
            cellCol = obj.gridCol + c;
            cellRow = obj.gridRow + r;
        }

        if (cellCol === col && cellRow === row) {
          return true;
        }
      }
    }
    return false;
  }

  updateAttackTarget(gameObject) {
    // Якщо юніт має групову ціль руху і "move" має вищий пріоритет ніж "attack",
    // не оновлюємо attackTarget і не змінюємо moveTarget
    if (gameObject.groupMoveTarget) {
      const priorities = gameObject.actionPriorities || [];
      const moveIndex = priorities.indexOf("move");
      const attackIndex = priorities.indexOf("attack");

      // Якщо move має вищий пріоритет - не втручаємося в рух до групової цілі
      if (moveIndex !== -1 && (attackIndex === -1 || moveIndex < attackIndex)) {
        return false;
      }
    }

    // Перевіряємо, чи є ціль атаки
    if (!gameObject.attackTarget || gameObject.attackTarget.isDead) {
      // Якщо цілі немає або вона мертва, знаходимо нову
      const nearestEnemy = this.findNearestEnemy(gameObject);

      if (!nearestEnemy) {
        // Якщо ворогів немає, скидаємо цілі
        this.moveAction.cancelMovement(gameObject);
        return false;
      }

      // Встановлюємо нову ціль
      gameObject.attackTarget = nearestEnemy;
    }

    // Перевіряємо, чи ціль в діапазоні ближньої атаки
    if (this.isEnemyInRange(gameObject, gameObject.attackTarget)) {
      // Якщо ціль в діапазоні атаки, зупиняємо рух
      if (gameObject.isMoving && this.moveAction) {
        this.moveAction.cancelMovement(gameObject);
      }
      gameObject.isRangedAttack = false;
      return true;
    }

    // Перевіряємо, чи ціль в діапазоні дальньої атаки
    if (gameObject.isRanged && gameObject.canShootRanged()) {
      const distance = this.getMinDistanceBetweenObjects(
        gameObject,
        gameObject.attackTarget
      );

      // Check if there are any enemies too close for ranged attack
      const tooCloseEnemies = this.findEnemiesCloserThan(
        gameObject,
        gameObject.minRangeDistance
      );

      if (
        !tooCloseEnemies &&
        distance >= gameObject.minRangeDistance &&
        distance <= gameObject.maxRangeDistance
      ) {
        // Zupynyayemo rukh
        if (gameObject.isMoving) {
          this.moveAction.cancelMovement(gameObject, false);
        }
        gameObject.isRangedAttack = true;
        gameObject.moveTarget = null;
        return true;
      }
    }

    // Якщо ціль не в діапазоні атаки, оновлюємо moveTarget
    const newTargetCol = gameObject.attackTarget.gridCol;
    const newTargetRow = gameObject.attackTarget.gridRow;

    // Перевіряємо чи ціль перемістилась (тільки якщо moveTarget вже існує і відрізняється)
    const targetMoved =
      gameObject.moveTarget &&
      (gameObject.moveTarget.col !== newTargetCol ||
        gameObject.moveTarget.row !== newTargetRow);

    if (targetMoved) {
      // Ціль перемістилась - скидаємо шлях для перерахунку
      gameObject.currentPath = null;
      gameObject.moveTarget = {
        col: newTargetCol,
        row: newTargetRow,
      };
    } else if (!gameObject.moveTarget) {
      // Якщо moveTarget ще не встановлений, встановлюємо його
      gameObject.moveTarget = {
        col: newTargetCol,
        row: newTargetRow,
      };
    }
    // Якщо moveTarget вже встановлений і координати ті самі - нічого не робимо

    // Якщо об'єкт не рухається, спробуємо почати рух
    if (!gameObject.isMoving && this.moveAction) {
      const canMove = this.moveAction.setMoveTarget(
        gameObject,
        gameObject.attackTarget.gridCol,
        gameObject.attackTarget.gridRow,
        [0] // allowedObstacleTypes
      );

      // Якщо не можемо рухатися, просто стоїмо на місці
      if (!canMove) {
        // Встановлюємо анімацію "idle", але тільки якщо об'єкт живий
        if (
          !gameObject.isDead &&
          gameObject.animator &&
          gameObject.animator.activeAnimation.name !== "idle"
        ) {
          gameObject.animator.setAnimation("idle");
        }
      }
    }

    return false;
  }
}
