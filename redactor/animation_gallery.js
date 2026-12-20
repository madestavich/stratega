// Галерея анімацій: усі юніти фракції (і їхні спрайти 2 рівня) грають одну й ту саму
// анімацію одночасно - для перевірки якості анімацій без клацання по одному юніту.
// Завантаження, анімація і малювання - ті самі класи, що й у грі.
import { ConfigLoader } from "../game_configs/configLoader.js";
import { SpriteLoader } from "../game_configs/spriteLoader.js";
import { Animator } from "../game_objects/animator.js";
import { Renderer } from "../game_objects/renderer.js";

// Як у gameManager: анімації оновлюються на 12 FPS (84 мс на кадр)
const FRAME_MS = 84;
const PADDING = 4;
// Порядок кнопок; інші анімації, якщо трапляться, йдуть після цих
const ANIMATION_ORDER = ["idle", "move", "attack", "range_attack", "hit", "death", "bullet", "icon"];
const TIER_LABELS = {
  tier_one: "Тір 1",
  tier_two: "Тір 2",
  tier_three: "Тір 3",
  tier_four: "Тір 4",
};

const configLoader = new ConfigLoader();
const spriteLoader = new SpriteLoader(configLoader);

const raceSelect = document.getElementById("raceSelect");
const animButtons = document.getElementById("animButtons");
const scaleSelect = document.getElementById("scaleSelect");
const flipCheck = document.getElementById("flipCheck");
const statusEl = document.getElementById("status");
const gallery = document.getElementById("gallery");

let races = {};
let cards = []; // { key, sheet, animator, renderer, canvas, ctx, note, bounds }
let currentAnimation = "idle";
let loadToken = 0;

// Юніти фракції по тірах: базовий ключ і ключ спрайта 2 рівня (upgrade.spriteKey)
function collectUnits(race) {
  const data = races[race];
  if (!data) return [];
  const tiers = race === "war_machines" ? { war_machines: data } : data.units || {};
  return Object.entries(tiers).map(([tier, units]) => ({
    tier,
    units: Object.entries(units).flatMap(([key, unit]) =>
      unit.upgrade?.spriteKey
        ? [{ key, level: 1 }, { key: unit.upgrade.spriteKey, level: 2 }]
        : [{ key, level: 1 }]
    ),
  }));
}

// Межі всіх кадрів юніта відносно frameCenter: розмір полотна не стрибає при зміні анімації,
// а ноги юніта стоять в одній точці. По X симетрично, бо юніт може бути віддзеркалений.
function computeBounds(sheet) {
  let half = 1;
  let top = 1;
  let bottom = 0;
  for (const [name, anim] of Object.entries(sheet.animations)) {
    if (name === "bullet" || name === "icon") continue;
    for (const f of anim.frames) {
      const left = f.frameCenter.x - f.x;
      const right = f.x + f.width - f.frameCenter.x;
      half = Math.max(half, left, right);
      top = Math.max(top, f.frameCenter.y - f.y);
      bottom = Math.max(bottom, f.y + f.height - f.frameCenter.y);
    }
  }
  return { half, top, bottom };
}

function animationNote(sheet, name) {
  if (sheet.isPlaceholder) return "заглушка: немає конфігу";
  const anim = sheet.animations[name];
  if (!anim) return "немає";
  if (anim.isFallback) return `запасна ← ${anim.fallbackOf}`;
  return "";
}

function renderAnimationButtons() {
  const names = new Set();
  cards.forEach((c) => Object.keys(c.sheet.animations).forEach((n) => names.add(n)));
  const ordered = [
    ...ANIMATION_ORDER.filter((n) => names.has(n)),
    ...[...names].filter((n) => !ANIMATION_ORDER.includes(n)).sort(),
  ];
  if (!ordered.includes(currentAnimation)) currentAnimation = ordered[0] || "idle";

  animButtons.innerHTML = "";
  ordered.forEach((name) => {
    const btn = document.createElement("button");
    btn.textContent = name;
    btn.classList.toggle("active", name === currentAnimation);
    btn.addEventListener("click", () => setAnimation(name));
    animButtons.appendChild(btn);
  });
}

// Усім юнітам одну анімацію з першого кадру, щоб їх було зручно порівнювати
function setAnimation(name) {
  currentAnimation = name;
  [...animButtons.children].forEach((b) => b.classList.toggle("active", b.textContent === name));
  cards.forEach((c) => {
    c.note.textContent = animationNote(c.sheet, name);
    c.animator.activeAnimation = null;
    if (!c.sheet.animations[name]) return;
    c.animator.setAnimation(name);
    // У галереї кожна анімація крутиться по колу, щоб death і hit можна було роздивитись
    c.animator.isLooping = true;
  });
  drawAll();
}

function resizeCanvases() {
  const scale = Number(scaleSelect.value);
  cards.forEach((c) => {
    c.canvas.width = Math.ceil((c.bounds.half * 2 + PADDING * 2) * scale);
    c.canvas.height = Math.ceil((c.bounds.top + c.bounds.bottom + PADDING * 2) * scale);
  });
  drawAll();
}

function drawAll() {
  const scale = Number(scaleSelect.value);
  const direction = flipCheck.checked ? { dx: -1, dy: 0 } : null;
  cards.forEach((c) => {
    const { ctx, canvas, animator, bounds } = c;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const f = animator.activeFrame;
    if (!animator.activeAnimation || !f) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    // Точка ніг юніта, як у GameObject.renderSprite
    const anchorX = PADDING + bounds.half;
    const anchorY = PADDING + bounds.top;
    c.renderer.draw(
      anchorX - (f.frameCenter.x - f.x),
      anchorY - (f.frameCenter.y - f.y),
      direction
    );
  });
}

async function loadRace(race) {
  const token = ++loadToken;
  gallery.innerHTML = "";
  cards = [];
  const groups = collectUnits(race);
  const keys = groups.flatMap((g) => g.units.map((u) => u.key));
  statusEl.textContent = `Завантаження ${keys.length} спрайтів…`;

  await spriteLoader.loadSprites(keys);
  if (token !== loadToken) return; // поки вантажилось, обрали іншу фракцію

  groups.forEach(({ tier, units }) => {
    const section = document.createElement("div");
    section.className = "tier";
    const title = document.createElement("h2");
    title.textContent = TIER_LABELS[tier] || tier;
    const row = document.createElement("div");
    row.className = "cards";
    section.append(title, row);
    gallery.appendChild(section);

    units.forEach(({ key, level }) => {
      const config = configLoader.getConfig(key);
      if (!config) return;
      const sheetKey = Object.keys(config)[0];
      const sheet = config[sheetKey];
      const animator = new Animator(config);
      animator.setSpritesheet(sheetKey);

      const card = document.createElement("div");
      card.className = "card";
      const canvas = document.createElement("canvas");
      const name = document.createElement("div");
      name.className = "name";
      name.innerHTML = level === 2 ? `${key} <span class="lvl">▲2</span>` : key;
      const note = document.createElement("div");
      note.className = "note";
      card.append(canvas, name, note);
      row.appendChild(card);

      const ctx = canvas.getContext("2d");
      cards.push({
        key,
        sheet,
        animator,
        renderer: new Renderer(ctx, animator),
        canvas,
        ctx,
        note,
        bounds: computeBounds(sheet),
      });
    });
  });

  statusEl.textContent = `${cards.length} юнітів`;
  renderAnimationButtons();
  resizeCanvases();
  setAnimation(currentAnimation);
}

let lastTick = performance.now();
function loop(now) {
  if (now - lastTick >= FRAME_MS) {
    // Без наздоганяння: після неактивної вкладки просто продовжуємо
    lastTick = now - ((now - lastTick) % FRAME_MS);
    cards.forEach((c) => c.animator.activeAnimation && c.animator.nextFrame());
    drawAll();
  }
  requestAnimationFrame(loop);
}

async function init() {
  races = (await configLoader.loadRacesConfig()) || {};
  Object.keys(races).forEach((race) => {
    const opt = document.createElement("option");
    opt.value = race;
    opt.textContent = race;
    raceSelect.appendChild(opt);
  });
  raceSelect.addEventListener("change", () => loadRace(raceSelect.value));
  scaleSelect.addEventListener("change", resizeCanvases);
  flipCheck.addEventListener("change", drawAll);
  if (raceSelect.value) await loadRace(raceSelect.value);
  requestAnimationFrame(loop);
}

init();
