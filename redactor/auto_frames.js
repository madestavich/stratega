import {
  ANIMATION_TYPES,
  analyzeSheet,
  analyzeSegment,
  buildConfig,
  detectBackground,
} from "./frameDetector.js";

const COLORS = {
  idle: "#4caf50",
  move: "#2196f3",
  attack: "#f44336",
  range_attack: "#ff9800",
  hit: "#e91e63",
  death: "#9c27b0",
  bullet: "#ffeb3b",
  icon: "#00bcd4",
  skip: "#777",
};
const colorOf = (name) => COLORS[name] || "#cddc39"; // власні назви - салатовий

const $ = (id) => document.getElementById(id);
const sheetCanvas = $("sheetCanvas");
const sheetCtx = sheetCanvas.getContext("2d");

const state = {
  image: null,
  imageData: null,
  fileName: "sheet.png",
  result: null,
  segments: [],
  pickedColor: null,
  activeSegment: -1,
  previewTimers: [],
};

// ---------- Завантаження ----------

function loadImage(src, fileName) {
  const img = new Image();
  img.onload = () => {
    state.image = img;
    state.fileName = fileName;
    sheetCanvas.width = img.width;
    sheetCanvas.height = img.height;
    sheetCtx.drawImage(img, 0, 0);
    state.imageData = sheetCtx.getImageData(0, 0, img.width, img.height);
    if (!$("unitName").value) {
      $("unitName").value = fileName.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_");
    }
    const bg = detectBackground(state.imageData);
    $("bgInfo").textContent =
      bg.mode === "alpha" ? "Знайдено прозорий фон" : `Колір фону: rgb(${bg.color.join(", ")})`;
    $("scanBtn").disabled = false;
    scan();
  };
  img.src = src;
}

$("fileInput").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  $("unitName").value = "";
  loadImage(URL.createObjectURL(file), file.name);
});

// ?src=../sprites/name.png - відкрити лист одразу (зручно для листів, що вже в репозиторії)
const params = new URLSearchParams(location.search);
if (params.get("src")) {
  const src = params.get("src");
  loadImage(src, src.split("/").pop());
}

// ---------- Налаштування ----------

for (const [inputId, labelId] of [
  ["tolerance", "tolVal"],
  ["mergeGap", "gapVal"],
  ["gapFactor", "splitVal"],
]) {
  $(inputId).addEventListener("input", () => ($(labelId).textContent = $(inputId).value));
  $(inputId).addEventListener("change", () => state.image && scan());
}
$("bgMode").addEventListener("change", () => state.image && scan());
$("scanBtn").addEventListener("click", scan);
$("mirror").addEventListener("change", renderSegments);
$("showSkipped").addEventListener("change", renderSegments);

function currentOptions() {
  const opts = {
    tolerance: Number($("tolerance").value),
    mergeGap: Number($("mergeGap").value),
    gapFactor: Number($("gapFactor").value),
  };
  const mode = $("bgMode").value;
  if (mode === "alpha") opts.background = { mode: "alpha", alphaThreshold: 16 };
  if (mode === "color") {
    const auto = detectBackground(state.imageData, opts);
    const color = state.pickedColor || (auto.mode === "color" ? auto.color : [255, 0, 255]);
    opts.background = { mode: "color", color, tolerance: opts.tolerance };
  }
  return opts;
}

// ---------- Сканування ----------

function scan() {
  if (!state.imageData) return;
  state.result = analyzeSheet(state.imageData, currentOptions());
  state.segments = state.result.segments;
  state.activeSegment = -1;
  $("downloadBtn").disabled = false;
  $("copyBtn").disabled = false;
  refresh();
}

function reanalyze(seg) {
  const r = state.result;
  seg.features = analyzeSegment(seg, r.mask, state.imageData.width, r.medianArea);
}

function refresh() {
  drawSheet();
  renderSegments();
  renderSummary();
}

// ---------- Лист з рамками ----------

function drawSheet() {
  if (!state.image) return;
  sheetCtx.clearRect(0, 0, sheetCanvas.width, sheetCanvas.height);
  sheetCtx.drawImage(state.image, 0, 0);
  state.segments.forEach((seg, si) => {
    const color = colorOf(seg.name);
    seg.boxes.forEach((b, bi) => {
      sheetCtx.save();
      sheetCtx.strokeStyle = color;
      sheetCtx.lineWidth = si === state.activeSegment ? 3 : 1.5;
      if (!seg.included[bi]) sheetCtx.setLineDash([4, 3]);
      sheetCtx.strokeRect(b.x + 0.5, b.y + 0.5, b.w, b.h);
      sheetCtx.restore();
    });
    const first = seg.boxes[0];
    sheetCtx.fillStyle = color;
    sheetCtx.font = "bold 11px Arial";
    sheetCtx.fillText(`${si + 1}:${seg.name}`, first.x, Math.max(10, first.y - 2));
  });
}

sheetCanvas.addEventListener("click", (e) => {
  const rect = sheetCanvas.getBoundingClientRect();
  const x = ((e.clientX - rect.left) * sheetCanvas.width) / rect.width;
  const y = ((e.clientY - rect.top) * sheetCanvas.height) / rect.height;

  if ($("bgMode").value === "color" && e.shiftKey === false && !hitSegment(x, y)) {
    const p = sheetCtx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
    state.pickedColor = [p[0], p[1], p[2]];
    $("bgInfo").textContent = `Колір фону: rgb(${state.pickedColor.join(", ")})`;
    // малюємо без рамок, щоб не підхопити колір рамки при наступному кліку
    scan();
    return;
  }
  const si = hitSegment(x, y);
  if (si !== null) {
    state.activeSegment = si;
    refresh();
    document.querySelector(`[data-seg="${si}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
});

function hitSegment(x, y) {
  for (let si = 0; si < state.segments.length; si++) {
    for (const b of state.segments[si].boxes) {
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return si;
    }
  }
  return null;
}

// ---------- Картки послідовностей ----------

function frameCenterOf(seg, i) {
  const b = seg.boxes[i];
  const foot = seg.features?.feet?.[i] ?? b.x + b.w / 2;
  if (seg.name === "bullet" || seg.name === "icon") return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  return { x: foot, y: b.y + b.h };
}

function startPreview(canvas, seg) {
  const ctx = canvas.getContext("2d");
  const active = seg.boxes.map((b, i) => i).filter((i) => seg.included[i]);
  // масштаб, щоб уся анімація влізла в прев'ю
  let left = 0, right = 0, up = 0;
  for (const i of active) {
    const b = seg.boxes[i];
    const c = frameCenterOf(seg, i);
    left = Math.max(left, c.x - b.x);
    right = Math.max(right, b.x + b.w - c.x);
    up = Math.max(up, c.y - b.y);
  }
  const scale = Math.min(2, (canvas.width - 10) / Math.max(1, 2 * Math.max(left, right)), (canvas.height - 10) / Math.max(1, up));
  let k = 0;
  const draw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "rgba(255,255,255,0.15)";
    ctx.beginPath();
    ctx.moveTo(0, canvas.height - 5);
    ctx.lineTo(canvas.width, canvas.height - 5);
    ctx.stroke();
    if (active.length === 0) return;
    const i = active[k % active.length];
    const b = seg.boxes[i];
    const c = frameCenterOf(seg, i);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(canvas.width / 2, seg.name === "bullet" || seg.name === "icon" ? canvas.height / 2 : canvas.height - 5);
    if ($("mirror").checked) ctx.scale(-1, 1);
    ctx.scale(scale, scale);
    ctx.drawImage(state.image, b.x, b.y, b.w, b.h, b.x - c.x, b.y - c.y, b.w, b.h);
    ctx.restore();
    k++;
  };
  draw();
  // 12 кадрів/с - так само, як анімації в грі
  state.previewTimers.push(setInterval(draw, 1000 / 12));
}

function thumb(seg, i) {
  const b = seg.boxes[i];
  const size = 40;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  c.className = "thumb" + (seg.included[i] ? "" : " off");
  const s = Math.min((size - 4) / b.w, (size - 4) / b.h, 1.5);
  const ctx = c.getContext("2d");
  ctx.drawImage(state.image, b.x, b.y, b.w, b.h, (size - b.w * s) / 2, (size - b.h * s) / 2, b.w * s, b.h * s);
  c.title = `кадр ${i + 1}: ${b.x},${b.y} ${b.w}×${b.h}`;
  return c;
}

function renderSegments() {
  state.previewTimers.forEach(clearInterval);
  state.previewTimers = [];
  const box = $("segments");
  box.innerHTML = "";
  const showSkipped = $("showSkipped").checked;
  // спершу ті, що отримали назву
  const order = state.segments
    .map((s, i) => i)
    .sort((a, b) => (state.segments[a].name === "skip") - (state.segments[b].name === "skip") || a - b);

  for (const si of order) {
    const seg = state.segments[si];
    if (seg.name === "skip" && !showSkipped) continue;
    const card = document.createElement("div");
    card.className = "seg" + (seg.name === "skip" ? " skip" : "") + (si === state.activeSegment ? " active" : "");
    card.dataset.seg = si;
    card.style.borderLeftColor = colorOf(seg.name);

    const head = document.createElement("div");
    head.className = "seg-head";
    const title = document.createElement("span");
    title.className = "seg-title";
    title.textContent = `#${si + 1} · ${seg.boxes.filter((_, i) => seg.included[i]).length} кадр.`;
    head.appendChild(title);

    const select = document.createElement("select");
    for (const name of ["skip", ...ANIMATION_TYPES, "інша назва…"]) {
      const o = document.createElement("option");
      o.value = name;
      o.textContent = name === "skip" ? "— пропустити" : name;
      select.appendChild(o);
    }
    if (![...select.options].some((o) => o.value === seg.name)) {
      const o = document.createElement("option");
      o.value = seg.name;
      o.textContent = seg.name;
      select.insertBefore(o, select.lastChild);
    }
    select.value = seg.name;
    select.addEventListener("change", () => {
      let name = select.value;
      if (name === "інша назва…") {
        name = (prompt("Назва анімації (латиницею):", "special") || "").trim();
        if (!name) name = seg.name;
      }
      // одна назва - одна послідовність: попередню з цією назвою пропускаємо
      if (name !== "skip") {
        state.segments.forEach((other) => {
          if (other !== seg && other.name === name) other.name = "skip";
        });
      }
      seg.name = name;
      refresh();
    });
    head.appendChild(select);

    const joinBtn = document.createElement("button");
    joinBtn.className = "secondary";
    joinBtn.textContent = "З'єднати";
    joinBtn.title = "Додати наступну послідовність у кінець цієї";
    joinBtn.disabled = si >= state.segments.length - 1;
    joinBtn.addEventListener("click", () => {
      const next = state.segments[si + 1];
      seg.boxes.push(...next.boxes);
      seg.included.push(...next.included);
      state.segments.splice(si + 1, 1);
      reanalyze(seg);
      refresh();
    });
    head.appendChild(joinBtn);
    card.appendChild(head);

    const body = document.createElement("div");
    body.className = "seg-body";
    const preview = document.createElement("canvas");
    preview.className = "preview";
    preview.width = 120;
    preview.height = 130;
    body.appendChild(preview);
    const thumbs = document.createElement("div");
    thumbs.className = "thumbs";
    seg.boxes.forEach((b, i) => {
      const t = thumb(seg, i);
      t.addEventListener("click", (e) => {
        if (e.altKey && i > 0) {
          // розрізати перед цим кадром
          const tail = { row: seg.row, boxes: seg.boxes.splice(i), included: seg.included.splice(i), name: "skip" };
          state.segments.splice(si + 1, 0, tail);
          reanalyze(seg);
          reanalyze(tail);
        } else {
          seg.included[i] = !seg.included[i];
        }
        refresh();
      });
      thumbs.appendChild(t);
    });
    body.appendChild(thumbs);
    card.appendChild(body);

    const f = seg.features;
    const tags = document.createElement("div");
    tags.className = "tags";
    tags.textContent = f
      ? `рух ${(f.motion * 100).toFixed(0)}% · цикл ${f.loopGap < f.motion * 1.5 ? "так" : "ні"} · висота в кінці ${(f.heightDrop * 100).toFixed(0)}%`
      : "";
    card.appendChild(tags);

    box.appendChild(card);
    startPreview(preview, seg);
  }
}

function renderSummary() {
  const names = new Set(state.segments.map((s) => s.name));
  $("summary").innerHTML = ["idle", "move", "attack", "death", "icon", "hit", "range_attack", "bullet"]
    .map((n) => `<span class="${names.has(n) ? "ok" : "miss"}">${n}</span>`)
    .join("");
}

// ---------- Експорт ----------

function makeConfig() {
  const unitName = ($("unitName").value || "unit").trim();
  return buildConfig(
    unitName,
    { fileName: state.fileName, width: state.image.width, height: state.image.height },
    state.segments
  );
}

$("downloadBtn").addEventListener("click", () => {
  const config = makeConfig();
  const name = Object.keys(config)[0];
  const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
});

$("copyBtn").addEventListener("click", async () => {
  await navigator.clipboard.writeText(JSON.stringify(makeConfig(), null, 2));
  $("copyBtn").textContent = "Скопійовано";
  setTimeout(() => ($("copyBtn").textContent = "Скопіювати JSON"), 1500);
});
