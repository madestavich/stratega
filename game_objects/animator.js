export class Animator {
  constructor(config) {
    this.config = config;
    this.activeSpritesheet = null;
    this.activeAnimation = null;
    this.activeFrame = null;
    this.isLooping = true;
    this.frameIndex = 0;
    this.hasFinished = false;
    this.defaultAnimation = "idle"; // Додаємо параметр для дефолтної анімації
  }

  setSpritesheet(spritesheet) {
    this.activeSpritesheet = this.config[spritesheet];
  }

  // Встановлення анімації і параметра loop
  setAnimation(
    animation,
    isLooping = true,
    defaultAnimation = this.defaultAnimation
  ) {
    // Якщо та сама анімація вже грає - не перезапускаємо її
    if (this.activeAnimation && this.activeAnimation.name === animation) {
      return;
    }

    // Перевіряємо чи анімація існує в конфігурації
    const newAnimation = this.activeSpritesheet?.animations?.[animation];
    if (!newAnimation) {
      console.warn(`Animation "${animation}" not found, skipping`);
      return; // Просто виходимо без помилки
    }

    this.hasFinished = false; // Явно скидаємо hasFinished на початку
    this.activeAnimation = newAnimation;

    // Перевіряємо чи в конфігурації анімації є параметр loop
    // Якщо є - використовуємо його, якщо ні - використовуємо переданий isLooping
    if (this.activeAnimation && this.activeAnimation.loop !== undefined) {
      this.isLooping = this.activeAnimation.loop;
    } else {
      this.isLooping = isLooping;
    }

    this.frameIndex = 0;
    this.setFrame();
    this.defaultAnimation = defaultAnimation;
  }

  /** Запускає анімацію з першого кадру, навіть якщо вона вже грає */
  restartAnimation(animation, isLooping = true) {
    this.activeAnimation = null;
    this.setAnimation(animation, isLooping);
  }

  // Встановлення кадру
  setFrame(frame = this.frameIndex) {
    this.activeFrame = this.activeAnimation.frames[frame];
  }

  // Перехід до наступного кадру
  nextFrame() {
    if (this.frameIndex < this.activeAnimation.frames.length - 1) {
      this.frameIndex++;
    } else if (this.isLooping) {
      this.frameIndex = 0;
      this.hasFinished = false;
    } else {
      this.hasFinished = true;
    }

    this.setFrame();

    // Одноразові анімації (наприклад "hit") самі повертаються в idle
    if (this.hasFinished && this.activeAnimation?.returnToIdle) {
      this.setAnimation(this.defaultAnimation || "idle");
    }
  }
}
