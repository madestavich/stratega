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
 *  5. splitSegments     - рядок -> послідовності кадрів: розрив там, де пропущене
 *                         місце в сітці (і проміжок, і крок центрів кадрів завеликі),
 *                         різко змінився розмір/вигляд або поруч портрет; крихітні
 *                         відірвані шматочки приєднуються до сусіднього кадру
 *  5b. mergeWrappedSegments - анімація, перенесена на наступний рядок, знову одна
 *  6. analyzeSegment    - ознаки: рух, цикл, зміна висоти/ширини, заповненість
 *  7. proposeAnimations - кожній послідовності пропонується назва анімації:
 *                         idle - найвища, move - наступна за нею, attack - середня
 *                         з трійки однакових за довжиною (вгору/прямо/вниз), решта - за ознаками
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

/**
 * Приєднує крихітні шматки (менше maxPixels) до сусіднього кадру, якщо вони
 * стоять до нього ближче, ніж до будь-чого іншого, і перекриваються з ним по
 * вертикалі. Рамка кадру розширюється, щоб шматок не загубився.
 */
function absorbSpecks(boxes, maxPixels) {
  const out = boxes.map((b) => ({ ...b }));
  const hDist = (a, b) =>
    Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  const vOverlap = (a, b) =>
    Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);
  for (let i = 0; i < out.length; i++) {
    const s = out[i];
    if (!s || s.pixels >= maxPixels) continue;
    let best = -1;
    let bestDist = Infinity;
    for (let j = 0; j < out.length; j++) {
      const b = out[j];
      // до портрета/іконки не чіпляємо: поруч з нею зазвичай підпис
      if (j === i || !b || b.pixels < maxPixels || isSolid(b) || !vOverlap(s, b)) continue;
      const d = hDist(s, b);
      if (d < bestDist) {
        bestDist = d;
        best = j;
      }
    }
    // шматок має бути ближче до кадру, ніж ширина самого шматка + трохи
    if (best < 0 || bestDist > Math.max(8, s.w)) continue;
    const b = out[best];
    const x = Math.min(b.x, s.x);
    const y = Math.min(b.y, s.y);
    out[best] = {
      ...b,
      x,
      y,
      w: Math.max(b.x + b.w, s.x + s.w) - x,
      h: Math.max(b.y + b.h, s.y + s.h) - y,
      pixels: b.pixels + s.pixels,
    };
    out[i] = null;
  }
  return out.filter(Boolean);
}

// Майже суцільний прямокутник: портрет чи іконка, а не кадр персонажа
function isSolid(box) {
  return box.pixels / (box.w * box.h) > 0.85;
}

export function splitSegments(rows, opts = {}, mask = null, width = 0) {
  const gapFactor = opts.gapFactor ?? 1.55;
  const segments = [];
  rows.forEach((row, rowIndex) => {
    // "Вага" кадру персонажа в цьому рядку: медіана пікселів високих шматків
    const maxH = Math.max(...row.boxes.map((b) => b.h));
    const refPixels = median(
      row.boxes.filter((b) => b.h >= maxH * 0.5).map((b) => b.pixels)
    );
    // Крихітні відірвані шматочки (пір'їна, бризка) впритул до кадру -
    // частина цього кадру, а не окрема послідовність
    row.boxes = absorbSpecks(row.boxes, refPixels * (opts.speckShare ?? 0.03));

    const gaps = [];
    for (let i = 1; i < row.boxes.length; i++) {
      const a = row.boxes[i - 1];
      gaps.push(row.boxes[i].x - (a.x + a.w));
    }
    // Статистику рядка рахуємо лише по сусідніх кадрах персонажа: дрібні
    // шматки (текст, міні-іконки) дають крихітні проміжки й інакше кожен
    // справжній проміжок здавався б розривом. Кадр персонажа - за кількістю
    // пікселів, а не висотою: тіло, що лежить, низьке, але не дрібне
    const big = (b) => b.pixels >= refPixels * (opts.bigShare ?? 0.2);
    const centers = row.boxes.map((b) => b.x + b.w / 2);
    const bigGaps = [];
    const bigPitches = [];
    for (let i = 1; i < row.boxes.length; i++) {
      if (!big(row.boxes[i - 1]) || !big(row.boxes[i])) continue;
      bigGaps.push(gaps[i - 1]);
      bigPitches.push(centers[i] - centers[i - 1]);
    }
    // типовий проміжок саме в цьому рядку (у різних листах сітка різна):
    // між кадрами персонажа і між будь-якими шматками
    const typicalGapAll = Math.max(3, median(gaps.filter((g) => g >= 0)));
    const typicalGap = bigGaps.length
      ? Math.max(3, median(bigGaps.filter((g) => g >= 0)))
      : typicalGapAll;
    // типовий крок між центрами кадрів: ширина кадру змінюється (лежачий,
    // спис убік), а крок сітки - ні
    const typicalPitch = median(bigPitches);
    let current = [row.boxes[0]];
    let lastPitch = 0;
    for (let i = 1; i < row.boxes.length; i++) {
      const prev = row.boxes[i - 1];
      const box = row.boxes[i];
      const gap = box.x - (prev.x + prev.w);
      const pitch = centers[i] - centers[i - 1];
      const sizeJump =
        Math.max(box.h, prev.h) / Math.max(1, Math.min(box.h, prev.h)) > 2.5 ||
        Math.max(box.w, prev.w) / Math.max(1, Math.min(box.w, prev.w)) > 2.5 ||
        // портрет/іконка (суцільний прямокутник) поруч із кадром персонажа
        isSolid(box) !== isSolid(prev);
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
      // розрив - пропущене місце в сітці: і проміжок, і крок центрів завеликі
      // (крок порівнюємо й з попереднім: сітка буває ширшою під кінець рядка)
      const bothBig = big(prev) && big(box);
      const gapBreak = bothBig
        ? gap > typicalGap * gapFactor + 8 &&
          pitch > Math.max(typicalPitch, lastPitch) * (opts.pitchFactor ?? 1.4)
        : gap > typicalGapAll * gapFactor + 8;
      if (gapBreak || sizeJump || visualJump) {
        segments.push({ row: rowIndex, boxes: current });
        current = [box];
        lastPitch = 0;
      } else {
        current.push(box);
        lastPitch = pitch;
      }
    }
    segments.push({ row: rowIndex, boxes: current });
  });
  return segments;
}

// ---------- 5b. Перенос анімації на наступний рядок ----------

/**
 * Довга анімація часто не влазить у рядок і продовжується з початку наступного.
 * Зливаємо останню послідовність рядка з першою послідовністю наступного рядка, якщо:
 *  - кадри того ж розміру;
 *  - наступна починається з лівого краю (там, де починається рядок вище);
 *  - рядок вище дійшов до правого краю листа АБО наступний рядок короткий (неповний);
 *  - перший кадр продовження схожий на останній, як звичайні сусідні кадри.
 */
export function mergeWrappedSegments(segments, rows, mask, width, opts = {}) {
  if (opts.mergeWrapped === false) return segments;
  const out = segments.slice();
  const medianOf = (arr) => median(arr);
  const stepDiffs = (boxes, scale) => {
    const feet = boxes.map((b) => footCenterX(mask, width, b));
    const sigs = boxes.map((b, i) => signature(mask, width, b, feet[i], scale));
    const d = [];
    for (let i = 1; i < sigs.length; i++) d.push(sigDiff(sigs[i - 1], sigs[i]));
    return d;
  };
  let i = 0;
  while (i < out.length - 1) {
    const a = out[i];
    const b = out[i + 1];
    const rowA = rows[a.row];
    const rowB = rows[b.row];
    const aLastInRow = i === out.length - 1 || out[i + 1].row !== a.row;
    const bFirstInRow = b.row !== a.row && (i + 1 === 0 || out[i].row !== b.row);
    if (!rowA || !rowB || b.row !== a.row + 1 || !aLastInRow || !bFirstInRow || a.boxes.length < 2) {
      i++;
      continue;
    }
    const wA = medianOf(a.boxes.map((x) => x.w));
    const hA = medianOf(a.boxes.map((x) => x.h));
    const wB = medianOf(b.boxes.map((x) => x.w));
    const hB = medianOf(b.boxes.map((x) => x.h));
    const sameSize = Math.abs(hB / hA - 1) < 0.3 && Math.max(wA, wB) / Math.max(1, Math.min(wA, wB)) < 1.6;

    const rowLeft = rowA.boxes[0].x;
    const startsLeft = b.boxes[0].x <= rowLeft + wA;

    const gaps = [];
    for (let k = 1; k < a.boxes.length; k++) gaps.push(a.boxes[k].x - (a.boxes[k - 1].x + a.boxes[k - 1].w));
    const gapA = Math.max(0, medianOf(gaps));
    const lastA = a.boxes[a.boxes.length - 1];
    const sheetRight = Math.max(width, ...rows.map((r) => { const l = r.boxes[r.boxes.length - 1]; return l.x + l.w; }));
    // правий край: справа немає місця ще на один кадр
    const rowsRight = Math.max(...rows.map((r) => { const l = r.boxes[r.boxes.length - 1]; return l.x + l.w; }));
    const reachesEdge =
      sheetRight - (lastA.x + lastA.w) < wA + gapA ||
      rowsRight - (lastA.x + lastA.w) < wA * 0.5 + gapA;
    const bAloneInRow = out.filter((s) => s.row === b.row).length === 1;
    // анімація вище займає весь рядок (починається з лівого краю)
    const aWholeRow = a.boxes[0].x <= rowLeft + 2 || (a.rows && a.rows.length > 1);
    // продовження - неповний рядок: коротше за рядок вище
    const shortRow = bAloneInRow && b.boxes.length < a.boxes.length / (a.rows ? a.rows.length : 1);

    let continuous = false;
    if (sameSize && startsLeft && aWholeRow && shortRow && reachesEdge) {
      const scale = {
        w: Math.max(...a.boxes.map((x) => x.w), ...b.boxes.map((x) => x.w)) * 1.2,
        h: Math.max(...a.boxes.map((x) => x.h), ...b.boxes.map((x) => x.h)) * 1.05,
      };
      const avg = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null);
      const typA = avg(stepDiffs(a.boxes, scale));
      const typB = avg(stepDiffs(b.boxes, scale)) ?? typA;
      // стик рядків має виглядати як звичайний крок цієї ж анімації
      const join = stepDiffs([lastA, b.boxes[0]], scale)[0];
      continuous = join <= Math.min(opts.visualJump ?? 0.3, Math.min(typA, typB) * 1.6 + 0.03);
    }
    if (continuous) {
      out.splice(i, 2, { row: a.row, rows: [...(a.rows || [a.row]), b.row], boxes: [...a.boxes, ...b.boxes] });
      // продовження може переноситись і далі: перевіряємо цю ж послідовність ще раз,
      // але тепер її "кінець" - у рядку b
      out[i].row = b.row;
      continue;
    }
    i++;
  }
  // row залишаємо рядком початку анімації (для idle зверху)
  out.forEach((s) => {
    if (s.rows) s.row = s.rows[0];
  });
  return out;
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
    top: Math.min(...boxes.map((b) => b.y)),
    box: n === 1 ? { x: boxes[0].x, y: boxes[0].y, w: boxes[0].w, h: boxes[0].h } : null,
    row: segment.row,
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

// Один кадр, майже повністю заповнений прямокутник: іконка, портрет чи міні-іконка
function isPortraitLike(f) {
  if (f.frames !== 1 || f.fill <= 0.88 || !f.box) return false;
  const { w, h } = f.box;
  return Math.min(w, h) >= 20 && Math.max(w, h) / Math.min(w, h) <= 2.2;
}

// Майже квадратний дрібний спрайт (міні-іконка), а не видовжений снаряд
function isSquareish(f) {
  if (!f.box) return false;
  const { w, h } = f.box;
  return Math.min(w, h) >= 12 && Math.max(w, h) / Math.min(w, h) <= 1.5;
}

// Чи може послідовність бути анімацією персонажа (а не іконкою чи снарядом)
function isCharacterAnim(f) {
  return f.frames >= 3 && f.relArea >= 0.3 && f.heightDrop >= 0.75 && !isPortraitLike(f);
}

function scoreFor(type, f) {
  const loopy = f.frames > 2 ? Math.max(0, 1 - f.loopGap / Math.max(0.02, f.motion * 2)) : 0;
  switch (type) {
    case "icon":
      return f.frames === 1 && f.fill > 0.85 && f.relArea > 0.2 ? 2 : 0;
    case "bullet":
      // маленька суцільна "картинка в рамці" (міні-іконка/портрет) - не снаряд
      if (isPortraitLike(f)) return 0;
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
 * Середня з першої трійки поспіль вільних анімацій персонажа (не смерть),
 * довжини яких відрізняються не більше ніж на кадр. -1, якщо такої нема.
 */
function findAttackTriple(features, result) {
  const free = [];
  features.forEach((f, i) => {
    if (result[i] === "skip" && isCharacterAnim(f) && scoreFor("death", f) === 0) {
      free.push(i);
    }
  });
  for (let k = 0; k + 2 < free.length; k++) {
    const [a, b, c] = [free[k], free[k + 1], free[k + 2]].map((i) => features[i].frames);
    if (a >= 4 && Math.abs(a - b) <= 1 && Math.abs(b - c) <= 1) return free[k + 1];
  }
  return -1;
}

/**
 * Пропонує назву анімації для кожної послідовності.
 * Кожну назву отримує не більше однієї послідовності; решта - "skip".
 */
export function proposeAnimations(features, opts = {}) {
  const result = features.map(() => "skip");
  const taken = new Set();
  // idle у листах зазвичай найвища анімація персонажа: беремо найвищу послідовність
  if (opts.idleOnTop !== false) {
    let top = -1;
    features.forEach((f, i) => {
      if (!isCharacterAnim(f)) return;
      if (top < 0 || f.top < features[top].top) top = i;
    });
    if (top >= 0) {
      result[top] = "idle";
      taken.add("idle");
      // хода в листах іде одразу за idle: наступна анімація персонажа
      if (opts.moveAfterIdle !== false) {
        const next = features.findIndex(
          (f, i) => i > top && isCharacterAnim(f) && f.frames >= 4
        );
        if (next >= 0) {
          result[next] = "move";
          taken.add("move");
        }
      }
      // Атака в листах - трійка однакових за довжиною анімацій (удар вгору,
      // прямо, вниз): беремо середню, пряму
      if (opts.attackTriple !== false) {
        const atk = findAttackTriple(features, result);
        if (atk >= 0) {
          result[atk] = "attack";
          taken.add("attack");
        }
      }
    }
  }
  // Іконка - найвища "картинка в рамці". Дрібні одиночні спрайти поряд з нею
  // (міні-іконка, маленький портрет) - не снаряди: пропускаємо їх.
  const excluded = new Set();
  let iconIdx = -1;
  features.forEach((f, i) => {
    if (result[i] !== "skip" || scoreFor("icon", f) <= 0) return;
    if (iconIdx < 0 || f.top < features[iconIdx].top) iconIdx = i;
  });
  if (iconIdx >= 0 && features[iconIdx].box) {
    result[iconIdx] = "icon";
    taken.add("icon");
    const ib = features[iconIdx].box;
    features.forEach((f, i) => {
      if (i === iconIdx || f.frames > 2 || !f.box) return;
      const b = f.box;
      const vOverlap = Math.min(ib.y + ib.h, b.y + b.h) - Math.max(ib.y, b.y);
      const hDist = Math.max(0, Math.max(ib.x, b.x) - Math.min(ib.x + ib.w, b.x + b.w));
      const nearIcon = vOverlap > Math.min(ib.h, b.h) * 0.3 && hDist <= ib.w * 2;
      if ((nearIcon && isSquareish(f)) || isPortraitLike(f)) excluded.add(i);
    });
  }
  const pairs = [];
  features.forEach((f, i) => {
    if (excluded.has(i)) return;
    for (const type of ANIMATION_TYPES) {
      const s = scoreFor(type, f);
      if (s > 0.35) pairs.push({ i, type, s });
    }
  });
  pairs.sort((a, b) => b.s - a.s);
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
  const segments = mergeWrappedSegments(
    splitSegments(rows, opts, mask, img.width),
    rows,
    mask,
    img.width,
    opts
  );
  const medArea = median(boxes.map((b) => b.w * b.h));
  const features = segments.map((s) => analyzeSegment(s, mask, img.width, medArea));
  const names = proposeAnimations(features, opts);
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
