/**
 * Нормалізація конфігів спрайтлистів.
 *
 * Мета: будь-який спрайтлист з будь-яким набором анімацій має працювати в грі.
 *  - Якщо якоїсь анімації немає (move, attack, death...), підставляємо запасну.
 *  - Якщо у кадру немає frameCenter, ставимо центр внизу кадру ("ноги").
 *  - Якщо немає ні конфігу, ні картинки, генеруємо кольорову заглушку,
 *    щоб юніт усе одно з'явився в грі і було видно, що спрайта бракує.
 */

// Порядок запасних анімацій: якщо немає ключа, пробуємо значення по черзі
export const ANIMATION_FALLBACKS = {
  idle: ["move", "attack"],
  move: ["idle"],
  attack: ["idle"],
  range_attack: ["attack", "idle"],
  icon: ["idle"],
  // death і hit навмисно без запасних: для них є окрема логіка
  // (death -> юніт тьмяніє, hit -> анімація просто не грає)
};

// Анімації, які граються один раз і повертаються в idle
export const ONE_SHOT_ANIMATIONS = ["hit"];

function frameHasCenter(frame) {
  return (
    frame.frameCenter &&
    Number.isFinite(frame.frameCenter.x) &&
    Number.isFinite(frame.frameCenter.y)
  );
}

function normalizeFrame(frame) {
  const f = { ...frame };
  f.x = Number(f.x) || 0;
  f.y = Number(f.y) || 0;
  f.width = Math.max(1, Number(f.width) || 1);
  f.height = Math.max(1, Number(f.height) || 1);
  if (!frameHasCenter(f)) {
    // За замовчуванням "ноги" юніта: низ кадру по центру
    f.frameCenter = { x: f.x + f.width / 2, y: f.y + f.height };
  }
  return f;
}

/**
 * Нормалізує один спрайтлист (значення під ключем у JSON конфігу)
 * @param {Object} sheet - { name, sourceImage, animations }
 * @returns {Object} той самий об'єкт (змінений на місці)
 */
export function normalizeSpritesheet(sheet) {
  if (!sheet.animations) sheet.animations = {};
  const anims = sheet.animations;

  // 1. Чистимо кадри, прибираємо порожні анімації
  for (const [name, anim] of Object.entries(anims)) {
    const frames = Array.isArray(anim?.frames) ? anim.frames : [];
    if (frames.length === 0) {
      delete anims[name];
      continue;
    }
    anim.name = anim.name || name;
    anim.frames = frames.map(normalizeFrame);
    if (ONE_SHOT_ANIMATIONS.includes(name)) {
      anim.loop = false;
      anim.returnToIdle = true;
    }
  }

  // 2. Якщо немає жодної анімації, нормалізувати нічого
  const realNames = Object.keys(anims);
  if (realNames.length === 0) return sheet;

  // 3. Запасні анімації для базового набору
  for (const [name, fallbacks] of Object.entries(ANIMATION_FALLBACKS)) {
    if (anims[name]) continue;
    const source =
      fallbacks.map((f) => anims[f]).find((a) => a && !a.isFallback) ||
      anims[realNames[0]];
    if (!source) continue;
    anims[name] = {
      ...source,
      name, // важливо: Animator порівнює по name
      frames: name === "icon" ? [source.frames[0]] : source.frames,
      isFallback: true,
      fallbackOf: source.name,
    };
    // Запасна атака і idle мають крутитися, іконка - один кадр
    delete anims[name].loop;
    delete anims[name].returnToIdle;
  }

  sheet.missingAnimations = ["idle", "move", "attack", "death"].filter(
    (n) => !anims[n] || anims[n].isFallback
  );
  return sheet;
}

/**
 * Нормалізує весь конфіг (об'єкт з одним або кількома спрайтлистами)
 */
export function normalizeSpriteConfig(config) {
  for (const key of Object.keys(config)) {
    normalizeSpritesheet(config[key]);
  }
  return config;
}

function hashColor(text) {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360}, 55%, 45%)`;
}

/**
 * Створює заглушку: картинку-плашку з ініціалами юніта і мінімальний набір анімацій.
 * Юніт з заглушкою повністю грабельний, просто виглядає як кольоровий щит.
 * @param {string} key - objectType юніта
 * @returns {Object} конфіг у тому ж форматі, що й game_configs/units/*.json
 */
export function createPlaceholderConfig(key) {
  const w = 48;
  const h = 64;
  const frames = 4; // idle, attack(2), death
  const canvas = document.createElement("canvas");
  canvas.width = w * frames;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  const color = hashColor(key);
  const initials = key
    .split("_")
    .map((p) => p[0] || "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const drawShield = (i, dx, tilt, alpha) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(i * w + w / 2 + dx, h - 4);
    ctx.rotate(tilt);
    ctx.fillStyle = color;
    ctx.strokeStyle = "#f5d76e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-18, -54);
    ctx.lineTo(18, -54);
    ctx.lineTo(18, -22);
    ctx.quadraticCurveTo(0, 0, 0, 0);
    ctx.quadraticCurveTo(-18, -10, -18, -22);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.font = "bold 15px Arial";
    ctx.textAlign = "center";
    ctx.fillText(initials, 0, -30);
    ctx.fillStyle = "#ffdf6e";
    ctx.font = "bold 11px Arial";
    ctx.fillText("?", 0, -14);
    ctx.restore();
  };
  drawShield(0, 0, 0, 1); // idle
  drawShield(1, 4, 0.15, 1); // attack 1
  drawShield(2, 8, 0.3, 1); // attack 2
  drawShield(3, 0, 1.2, 0.6); // death

  const frame = (i) => ({
    x: i * w,
    y: 0,
    width: w,
    height: h,
    frameCenter: { x: i * w + w / 2, y: h },
  });

  const config = {
    [key]: {
      name: key,
      isPlaceholder: true,
      // canvas можна малювати через drawImage так само, як Image
      sourceImage: { link: canvas, width: canvas.width, height: canvas.height },
      animations: {
        idle: { name: "idle", frames: [frame(0)] },
        move: { name: "move", frames: [frame(0), frame(1)] },
        attack: { name: "attack", frames: [frame(1), frame(2), frame(1)] },
        range_attack: {
          name: "range_attack",
          frames: [frame(1), frame(2), { ...frame(2), bulletPoint: { x: 2 * w + w, y: h / 2 } }],
        },
        bullet: {
          name: "bullet",
          frames: [{ x: 2 * w + w / 2 - 3, y: 6, width: 6, height: 6, frameCenter: { x: 2 * w + w / 2, y: 9 } }],
        },
        death: { name: "death", frames: [frame(3)] },
        icon: { name: "icon", frames: [frame(0)] },
      },
    },
  };
  return normalizeSpriteConfig(config);
}
