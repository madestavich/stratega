/**
 * Автопошук кадрів і автопідбір анімацій у спрайтлисті.
 *
 * Працює з будь-яким листом: прозорий фон або суцільний колір-ключ.
 * Чисті функції без DOM: на вхід { data, width, height } (як ImageData),
 * тому модуль працює і в браузері (redactor/auto_frames.html), і в Node для тестів.
 *
 * Кроки:
 *  1. detectBackground  - прозорість чи колір фону
 *  2. buildMask         - маска "є піксель спрайта"
 *  3. findBoxes         - зв'язні області -> прямокутники, близькі зливаються
 *  4. groupRows         - прямокутники -> рядки
 *  5. splitSegments     - рядок -> послідовності кадрів (по великих проміжках)
 *  6. analyzeSegment    - ознаки: рух, цикл, зміна висоти/ширини, заповненість
 *  7. proposeAnimations - кожній послідовності пропонується назва анімації
 *  8. buildConfig       - JSON у форматі game_configs/units/*.json
 */

export const ANIMATION_TYPES = [
  "idle",
  "move",
  "attack",
  "range_attack",
  "hit",
  "death",
  "bullet",
  "icon",
];

// ---------- 1. Фон ----------

export function detectBackground(img, opts = {}) {
  const { data, width, height } = img;
  const total = width * height;
  let transparent = 0;
  const step = Math.max(1, Math.floor(total / 200000));
  let sampled = 0;
  for (let i = 0; i < total; i += step) {
    sampled++;
    if (data[i * 4 + 3] < 16) transparent++;
  }
  if (transparent / sampled > 0.05) {
    return { mode: "alpha", alphaThreshold: opts.alphaThreshold ?? 16 };
  }

  // Колір-ключ: найчастіший колір по краях листа
  const counts = new Map();
  const add = (x, y) => {
    const o = (y * width + x) * 4;
    // квантуємо, щоб шум JPEG/палітри не заважав
    const key = `${data[o] >> 3},${data[o + 1] >> 3},${data[o + 2] >> 3}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  };
  for (let x = 0; x < width; x++) {
    add(x, 0);
    add(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    add(0, y);
    add(width - 1, y);
  }
  let bestKey = null;
  let best = -1;
  for (const [k, c] of counts) {
    if (c > best) {
      best = c;
      bestKey = k;
    }
  }
  const [r, g, b] = bestKey.split(",").map((v) => (Number(v) << 3) + 4);
  return { mode: "color", color: [r, g, b], tolerance: opts.tolerance ?? 40 };
}

// ---------- 2. Маска ----------

export function buildMask(img, bg) {
  const { data, width, height } = img;
  const mask = new Uint8Array(width * height);
  if (bg.mode === "alpha") {
    const t = bg.alphaThreshold ?? 16;
    for (let i = 0; i < width * height; i++) {
      mask[i] = data[i * 4 + 3] >= t ? 1 : 0;
    }
  } else {
    const [r, g, b] = bg.color;
    const tol = bg.tolerance ?? 40;
    for (let i = 0; i < width * height; i++) {
      const o = i * 4;
      if (data[o + 3] < 16) continue;
      const d =
        Math.abs(data[o] - r) + Math.abs(data[o + 1] - g) + Math.abs(data[o + 2] - b);
      mask[i] = d > tol ? 1 : 0;
    }
  }
  return mask;
}

// ---------- 3. Прямокутники ----------

export function findBoxes(mask, width, height, opts = {}) {
  const mergeGap = opts.mergeGap ?? 3;
  const minPixels = opts.minPixels ?? 12;
  const labels = new Int32Array(width * height);
  const boxes = [];
  const stack = new Int32Array(width * height);

  for (let start = 0; start < width * height; start++) {
    if (!mask[start] || labels[start]) continue;
    const id = boxes.length + 1;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = id;
    let minX = width,
      minY = height,
      maxX = 0,
      maxY = 0,
      count = 0;
    while (sp > 0) {
      const p = stack[--sp];
      const x = p % width;
      const y = (p - x) / width;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          if (mask[q] && !labels[q]) {
            labels[q] = id;
            stack[sp++] = q;
          }
        }
      }
    }
    boxes.push({ x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, pixels: count });
  }

  // Зливаємо близькі шматки (зброя, тінь, відірвані частини)
  let merged = boxes.slice();
  let changed = true;
  while (changed) {
    changed = false;
    const out = [];
    const used = new Array(merged.length).fill(false);
    for (let i = 0; i < merged.length; i++) {
      if (used[i]) continue;
      let a = merged[i];
      used[i] = true;
      for (let j = i + 1; j < merged.length; j++) {
        if (used[j]) continue;
        const b = merged[j];
        if (
          a.x - mergeGap <= b.x + b.w &&
          b.x - mergeGap <= a.x + a.w &&
          a.y - mergeGap <= b.y + b.h &&
          b.y - mergeGap <= a.y + a.h
        ) {
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          a = {
            x,
            y,
            w: Math.max(a.x + a.w, b.x + b.w) - x,
            h: Math.max(a.y + a.h, b.y + b.h) - y,
            pixels: a.pixels + b.pixels,
          };
          used[j] = true;
          changed = true;
        }
      }
      out.push(a);
    }
    merged = out;
  }
  return merged.filter((b) => b.pixels >= minPixels);
}

// ---------- 4. Рядки ----------

export function groupRows(boxes) {
  const sorted = boxes.slice().sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const rows = [];
  for (const box of sorted) {
    let best = null;
    let bestOverlap = 0;
    for (const row of rows) {
      const top = Math.max(row.top, box.y);
      const bottom = Math.min(row.bottom, box.y + box.h);
      const overlap = (bottom - top) / Math.min(box.h, row.bottom - row.top);
      if (overlap > 0.4 && overlap > bestOverlap) {
        best = row;
        bestOverlap = overlap;
      }
    }
    if (best) {
      best.boxes.push(box);
      best.top = Math.min(best.top, box.y);
      best.bottom = Math.max(best.bottom, box.y + box.h);
    } else {
      rows.push({ top: box.y, bottom: box.y + box.h, boxes: [box] });
    }
  }
  rows.sort((a, b) => a.top - b.top);
  rows.forEach((r) => r.boxes.sort((a, b) => a.x - b.x));
  return rows;
}

// ---------- 5. Послідовності ----------

function median(values) {
  if (values.length === 0) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export function splitSegments(rows, opts = {}, mask = null, width = 0) {
  const gapFactor = opts.gapFactor ?? 1.55;
  const segments = [];
  rows.forEach((row, rowIndex) => {
    const gaps = [];
    for (let i = 1; i < row.boxes.length; i++) {
      const a = row.boxes[i - 1];
      gaps.push(row.boxes[i].x - (a.x + a.w));
    }
    // типовий проміжок саме в цьому рядку (у різних листах сітка різна)
    const typicalGap = Math.max(3, median(gaps.filter((g) => g >= 0)));
    let current = [row.boxes[0]];
    for (let i = 1; i < row.boxes.length; i++) {
      const prev = row.boxes[i - 1];
      const box = row.boxes[i];
      const gap = box.x - (prev.x + prev.w);
      const sizeJump =
        Math.max(box.h, prev.h) / Math.max(1, Math.min(box.h, prev.h)) > 2.5;
      // різка зміна вигляду між сусідніми кадрами -> інша анімація
      let visualJump = false;
      if (mask && !sizeJump) {
        const scale = {
          w: Math.max(prev.w, box.w) * 1.2,
          h: Math.max(prev.h, box.h) * 1.05,
        };
        const d = sigDiff(
          signature(mask, width, prev, footCenterX(mask, width, prev), scale),
          signature(mask, width, box, footCenterX(mask, width, box), scale)
        );
        visualJump = d > (opts.visualJump ?? 0.3);
      }
      if (gap > typicalGap * gapFactor + 8 || sizeJump || visualJump) {
        segments.push({ row: rowIndex, boxes: current });
        current = [box];
      } else {
        current.push(box);
      }
    }
    segments.push({ row: rowIndex, boxes: current });
  });
  return segments;
}

// ---------- 6. Ознаки ----------

const SIG_W = 16;
const SIG_H = 20;

// Центр "ніг": середнє x пікселів у нижній чверті кадру
export function footCenterX(mask, width, box) {
  const startY = box.y + Math.floor(box.h * 0.75);
  let sum = 0;
  let n = 0;
  for (let y = startY; y < box.y + box.h; y++) {
    for (let x = box.x; x < box.x + box.w; x++) {
      if (mask[y * width + x]) {
        sum += x;
        n++;
      }
    }
  }
  return n > 0 ? sum / n : box.x + box.w / 2;
}

// Зменшений "відбиток" кадру, вирівняний по ногах, для порівняння схожості
export function signature(mask, width, box, footX, scale) {
  const sig = new Float32Array(SIG_W * SIG_H);
  const cellW = scale.w / SIG_W;
  const cellH = scale.h / SIG_H;
  const left = footX - scale.w / 2;
  const top = box.y + box.h - scale.h;
  for (let sy = 0; sy < SIG_H; sy++) {
    for (let sx = 0; sx < SIG_W; sx++) {
      let hit = 0;
      let n = 0;
      const x0 = Math.floor(left + sx * cellW);
      const y0 = Math.floor(top + sy * cellH);
      const stepX = Math.max(1, Math.floor(cellW / 3));
      const stepY = Math.max(1, Math.floor(cellH / 3));
      for (let y = y0; y < y0 + cellH; y += stepY) {
        for (let x = x0; x < x0 + cellW; x += stepX) {
          n++;
          if (x < box.x || x >= box.x + box.w || y < box.y || y >= box.y + box.h) continue;
          if (mask[y * width + x]) hit++;
        }
      }
      sig[sy * SIG_W + sx] = n ? hit / n : 0;
    }
  }
  return sig;
}

export function sigDiff(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}

export function analyzeSegment(segment, mask, width, globalMedianArea) {
  const boxes = segment.boxes;
  const scale = {
    w: Math.max(...boxes.map((b) => b.w)) * 1.2,
    h: Math.max(...boxes.map((b) => b.h)) * 1.05,
  };
  const feet = boxes.map((b) => footCenterX(mask, width, b));
  const sigs = boxes.map((b, i) => signature(mask, width, b, feet[i], scale));
  const n = boxes.length;
  let motion = 0;
  for (let i = 1; i < n; i++) motion += sigDiff(sigs[i - 1], sigs[i]);
  motion = n > 1 ? motion / (n - 1) : 0;
  const loopGap = n > 2 ? sigDiff(sigs[n - 1], sigs[0]) : 1;
  const heights = boxes.map((b) => b.h);
  const widths = boxes.map((b) => b.w);
  const areas = boxes.map((b) => b.w * b.h);
  const avgArea = areas.reduce((s, a) => s + a, 0) / n;
  const fill = boxes.reduce((s, b) => s + b.pixels / (b.w * b.h), 0) / n;
  const headTail = Math.max(1, Math.ceil(n / 3));
  const avg = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const startH = avg(heights.slice(0, headTail));
  const endH = avg(heights.slice(-headTail));
  return {
    frames: n,
    feet,
    motion, // середня різниця сусідніх кадрів (0..1)
    loopGap, // різниця останнього і першого кадру (мало -> анімація циклічна)
    heightDrop: endH / Math.max(1, startH), // < 0.7 -> падіння (смерть)
    widthSpread: Math.max(...widths) / Math.max(1, Math.min(...widths)),
    relArea: avgArea / Math.max(1, globalMedianArea),
    fill,
  };
}

// ---------- 7. Пропозиції ----------

function scoreFor(type, f) {
  const loopy = f.frames > 2 ? Math.max(0, 1 - f.loopGap / Math.max(0.02, f.motion * 2)) : 0;
  switch (type) {
    case "icon":
      return f.frames === 1 && f.fill > 0.85 && f.relArea > 0.2 ? 2 : 0;
    case "bullet":
      return f.relArea < 0.12 && f.frames <= 4 ? 1.5 - f.relArea * 4 : 0;
    case "death":
      if (f.frames < 3 || f.relArea < 0.2) return 0;
      return f.heightDrop < 0.75 ? 1.2 + (0.75 - f.heightDrop) * 2 : 0;
    case "idle":
      if (f.frames < 3 || f.relArea < 0.3 || f.heightDrop < 0.75) return 0;
      return 0.4 + loopy * 0.6 + Math.max(0, 0.12 - f.motion) * 4;
    case "move":
      if (f.frames < 4 || f.relArea < 0.3 || f.heightDrop < 0.75) return 0;
      return 0.3 + loopy * 0.5 + Math.min(f.motion, 0.25) * 3;
    case "attack":
      if (f.frames < 3 || f.relArea < 0.3 || f.heightDrop < 0.7) return 0;
      return 0.3 + (f.widthSpread - 1) * 1.5 + (1 - loopy) * 0.3 + Math.min(f.motion, 0.3);
    case "range_attack":
      // окремо не вгадуємо: виглядає як атака, юзер вибирає сам
      return 0;
    case "hit":
      if (f.frames < 2 || f.frames > 5 || f.relArea < 0.3) return 0;
      return 0.3 + (1 - Math.min(1, f.widthSpread - 1)) * 0.2;
    default:
      return 0;
  }
}

/**
 * Пропонує назву анімації для кожної послідовності.
 * Кожну назву отримує не більше однієї послідовності; решта - "skip".
 */
export function proposeAnimations(features) {
  const pairs = [];
  features.forEach((f, i) => {
    for (const type of ANIMATION_TYPES) {
      const s = scoreFor(type, f);
      if (s > 0.35) pairs.push({ i, type, s });
    }
  });
  pairs.sort((a, b) => b.s - a.s);
  const result = features.map(() => "skip");
  const taken = new Set();
  for (const p of pairs) {
    if (result[p.i] !== "skip" || taken.has(p.type)) continue;
    result[p.i] = p.type;
    taken.add(p.type);
  }
  return result;
}

// ---------- 8. Повний аналіз і конфіг ----------

export function analyzeSheet(img, opts = {}) {
  const bg = opts.background || detectBackground(img, opts);
  const mask = buildMask(img, bg);
  const boxes = findBoxes(mask, img.width, img.height, opts);
  const rows = groupRows(boxes);
  const segments = splitSegments(rows, opts, mask, img.width);
  const medArea = median(boxes.map((b) => b.w * b.h));
  const features = segments.map((s) => analyzeSegment(s, mask, img.width, medArea));
  const names = proposeAnimations(features);
  segments.forEach((s, i) => {
    s.features = features[i];
    s.name = names[i];
    s.included = s.boxes.map(() => true);
  });
  return { background: bg, boxes, rows, segments, mask, medianArea: medArea };
}

/**
 * Кадр у форматі гри. frameCenter = "ноги" юніта (центр нижньої частини),
 * тому кадри однієї анімації не стрибають, навіть якщо зброя виходить убік.
 */
export function boxToFrame(box, footX) {
  return {
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    frameCenter: { x: Math.round(footX ?? box.x + box.w / 2), y: box.y + box.h },
  };
}

export function buildConfig(unitName, sheetInfo, segments) {
  const animations = {};
  for (const seg of segments) {
    if (!seg.name || seg.name === "skip") continue;
    let name = seg.name;
    // дві послідовності з однією назвою -> attack, attack_2 ...
    let k = 2;
    while (animations[name]) name = `${seg.name}_${k++}`;
    const frames = [];
    seg.boxes.forEach((box, i) => {
      if (seg.included && !seg.included[i]) return;
      const feet = seg.features?.feet?.[i];
      const frame = boxToFrame(box, seg.name === "bullet" ? undefined : feet);
      if (seg.name === "bullet" || seg.name === "icon") {
        frame.frameCenter = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
      }
      frames.push(frame);
    });
    if (frames.length === 0) continue;
    if (seg.name === "range_attack") {
      // точка вильоту снаряда: передній край на 40% висоти останнього кадру
      const last = frames[frames.length - 1];
      last.bulletPoint = {
        x: last.x + last.width,
        y: Math.round(last.y + last.height * 0.4),
      };
    }
    animations[name] = { name, frames };
  }
  return {
    [unitName]: {
      name: unitName,
      sourceImage: {
        link: `../sprites/${sheetInfo.fileName}`,
        width: sheetInfo.width,
        height: sheetInfo.height,
      },
      animations,
    },
  };
}
