#!/usr/bin/env node
/**
 * Переносить баланс, підібраний навчанням, у гру: ціни і силу юнітів (game_configs/races.json),
 * ціни вивчення заклять (game_configs/spells.json).
 *
 *   node bots/apply-balance.mjs [--from bots-data/balance.json | --state bots-data/state.json] [--write]
 *
 * З --state і --write накладка в стані обнуляється (баланс уже в грі), навчені боти лишаються.
 * Без --write лише показує, що зміниться. З --write міняє тільки потрібні числа в races.json
 * (форматування файлу лишається як було) і поле learnCost у spells.json; далі - коміт і деплой.
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { ROOT } from "./engine.mjs";
import { parseArgs, takeLock } from "./train.mjs";

/** Позиції числових значень у JSON-тексті з їхніми шляхами (щоб міняти число, не чіпаючи формат) */
export function numberSpans(text) {
  const spans = [];
  const stack = []; // { type: "obj"|"arr", key, index }
  let i = 0;
  let pendingKey = null;
  const pathNow = () => {
    const p = [];
    for (const f of stack) p.push(f.type === "obj" ? f.key : f.index);
    return p;
  };
  const afterValue = () => {
    const top = stack[stack.length - 1];
    if (top?.type === "arr") top.index++;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const str = JSON.parse(text.slice(i, j + 1));
      const top = stack[stack.length - 1];
      let k = j + 1;
      while (/\s/.test(text[k])) k++;
      if (top?.type === "obj" && text[k] === ":") {
        top.key = str;
        pendingKey = str;
      } else afterValue();
      i = j + 1;
      continue;
    }
    if (c === "{" || c === "[") {
      stack.push({ type: c === "{" ? "obj" : "arr", key: null, index: 0 });
      i++;
      continue;
    }
    if (c === "}" || c === "]") {
      stack.pop();
      afterValue();
      i++;
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      let j = i;
      while (/[-+0-9.eE]/.test(text[j])) j++;
      spans.push({ path: pathNow(), start: i, end: j, value: Number(text.slice(i, j)) });
      afterValue();
      i = j;
      continue;
    }
    if (text.startsWith("true", i) || text.startsWith("null", i)) {
      afterValue();
      i += 4;
      continue;
    }
    if (text.startsWith("false", i)) {
      afterValue();
      i += 5;
      continue;
    }
    i++;
  }
  return spans;
}

/** Шлях ціни юніта в races.json за ключем 1 або 2 рівня */
export function costPath(races, key) {
  if (races.war_machines?.[key]) return ["war_machines", key, "cost"];
  // як configLoader.buildUnitLookup: ключ 2 рівня - спрайт покращеної істоти, а якщо такий
  // ключ уже зайнятий базовим юнітом - "<база>__2"
  const bases = new Set(Object.keys(races.war_machines || {}));
  for (const [race, data] of Object.entries(races)) {
    if (race !== "war_machines") for (const units of Object.values(data.units || {})) for (const b of Object.keys(units)) bases.add(b);
  }
  for (const [race, data] of Object.entries(races)) {
    if (race === "war_machines") continue;
    for (const [tier, units] of Object.entries(data.units || {})) {
      for (const [base, cfg] of Object.entries(units)) {
        if (base === key) return [race, "units", tier, base, "cost"];
        const sk = cfg.upgrade?.spriteKey;
        const l2 = sk && (bases.has(sk) ? `${base}__2` : sk);
        if (cfg.upgrade && l2 === key) return [race, "units", tier, base, "upgrade", "cost"];
      }
    }
  }
  return null;
}

export function applyCosts(text, costs) {
  const races = JSON.parse(text);
  const spans = numberSpans(text);
  const edits = [];
  const missing = [];
  for (const [key, cost] of Object.entries(costs)) {
    const p = costPath(races, key);
    const span = p && spans.find((s) => s.path.length === p.length && s.path.every((x, i) => x === p[i]));
    if (!span) {
      missing.push(key);
      continue;
    }
    if (span.value !== cost) edits.push({ key, from: span.value, to: cost, span });
  }
  let out = text;
  for (const e of [...edits].sort((a, b) => b.span.start - a.span.start)) {
    out = out.slice(0, e.span.start) + String(e.to) + out.slice(e.span.end);
  }
  return { text: out, edits, missing };
}

/**
 * Значення з накладки (ціни, сила, ціни заклять), записані у races.json і spells.json.
 * Повертає { racesText, spellsText, edits, missing }.
 */
export async function applyOverlayToFiles(overlay) {
  const { loadEngine } = await import("./engine.mjs");
  const engine = await loadEngine();
  engine.applyOverlay(overlay);
  const racesFile = path.join(ROOT, "game_configs", "races.json");
  const text = fs.readFileSync(racesFile, "utf8");
  const spans = numberSpans(text);
  const at = (p) => spans.find((s) => s.path.length === p.length && s.path.every((x, i) => x === p[i]));
  const fields = [
    ["cost"],
    ["health"],
    ["attackDamage"],
    ["bulletConfig", "bulletDamage"],
    ["upgrade", "cost"],
    ["upgrade", "stats", "health"],
    ["upgrade", "stats", "attackDamage"],
    ["upgrade", "stats", "bulletDamage"],
    ["upgrade", "bulletConfig", "bulletDamage"],
  ];
  const get = (obj, p) => p.reduce((o, k) => (o == null ? undefined : o[k]), obj);
  const edits = [];
  const missing = [];
  const races = engine.cl.racesConfig;
  const visit = (prefix, key, cfg) => {
    for (const f of fields) {
      const want = get(cfg, f);
      if (want === undefined) continue;
      const span = at([...prefix, key, ...f]);
      if (!span) {
        missing.push(`${key}.${f.join(".")}`);
        continue;
      }
      if (span.value !== want) edits.push({ key: `${key}.${f.join(".")}`, from: span.value, to: want, span });
    }
  };
  for (const [race, data] of Object.entries(races)) {
    if (race === "war_machines") for (const [k, cfg] of Object.entries(data)) visit(["war_machines"], k, cfg);
    else for (const [tier, units] of Object.entries(data.units || {})) for (const [k, cfg] of Object.entries(units)) visit([race, "units", tier], k, cfg);
  }
  let racesText = text;
  for (const e of [...edits].sort((a, b) => b.span.start - a.span.start)) {
    racesText = racesText.slice(0, e.span.start) + String(e.to) + racesText.slice(e.span.end);
  }
  JSON.parse(racesText);

  // закляття: поле learnCost (spells.json форматований стандартно - переписуємо цілком)
  const spellsFile = path.join(ROOT, "game_configs", "spells.json");
  const spells = JSON.parse(fs.readFileSync(spellsFile, "utf8"));
  const spellCosts = overlay.spellCosts || {};
  for (const [id, sp] of Object.entries(spells)) {
    const want = spellCosts[id];
    if (want !== undefined && sp.learnCost !== want) {
      edits.push({ key: `spell:${id}.learnCost`, from: sp.learnCost ?? engine.originalSpellCosts[id], to: want });
      sp.learnCost = want;
    }
  }
  const spellsText = JSON.stringify(spells, null, 2) + "\n";

  // плата за відкриття 2 рівня (множник від ціни юніта 2 рівня)
  const progressionFile = path.join(ROOT, "game_configs", "progression.json");
  let progressionText = fs.readFileSync(progressionFile, "utf8");
  if (overlay.unlockMultiplier !== undefined) {
    const span = numberSpans(progressionText).find((s) => s.path.join(".") === "unitUpgrade.unlockCostMultiplier");
    if (span && span.value !== overlay.unlockMultiplier) {
      edits.push({ key: "progression.unlockCostMultiplier", from: span.value, to: overlay.unlockMultiplier });
      progressionText = progressionText.slice(0, span.start) + String(overlay.unlockMultiplier) + progressionText.slice(span.end);
    }
  }
  return { racesText, spellsText, progressionText, edits, missing, racesFile, spellsFile, progressionFile };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const release = args.state && args.write ? takeLock(path.resolve(args.state), 7 * 24 * 3600 * 1000) : () => {};
  if (!release) {
    process.stdout.write("Навчання ще працює з цим станом - спершу зупиніть його (Ctrl+C), потім повторіть.\n");
    process.exit(1);
  }
  let overlay;
  if (args.state) overlay = JSON.parse(fs.readFileSync(args.state, "utf8")).overlay || {};
  else overlay = JSON.parse(fs.readFileSync(args.from || path.join(ROOT, "bots-data", "balance.json"), "utf8"));
  const { racesText, spellsText, progressionText, edits, missing, racesFile, spellsFile, progressionFile } = await applyOverlayToFiles(overlay);
  const out = (s) => process.stdout.write(s + "\n");
  for (const e of edits) out(`${e.key.padEnd(40)} ${String(e.from).padStart(7)} -> ${e.to}`);
  if (missing.length) out(`Не знайдено в races.json (не змінено): ${missing.join(", ")}`);
  if (args.write) {
    fs.writeFileSync(racesFile, racesText);
    fs.writeFileSync(spellsFile, spellsText);
    fs.writeFileSync(progressionFile, progressionText);
    out(`Записано ${edits.length} змін у game_configs/races.json і spells.json`);
    if (args.state) {
      // баланс тепер у самій грі: накладку обнуляємо, щоб навчання не застосувало її вдруге
      const state = JSON.parse(fs.readFileSync(args.state, "utf8"));
      state.appliedOverlays = [...(state.appliedOverlays || []), { at: new Date().toISOString(), overlay: state.overlay }].slice(-10);
      state.overlay = {};
      state.overlayVersion = (state.overlayVersion || 0) + 1;
      fs.writeFileSync(args.state, JSON.stringify(state));
      out(`Накладку в ${args.state} обнулено (ціни вже в грі), боти збережені.`);
    }
  } else {
    out(`${edits.length} значень зміниться. Додайте --write, щоб записати.`);
  }
  release();
  process.exit(0);
}
