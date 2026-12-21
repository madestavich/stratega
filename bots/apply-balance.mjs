#!/usr/bin/env node
/**
 * Переносить ціни, підібрані навчанням, у гру (game_configs/races.json).
 *
 *   node bots/apply-balance.mjs [--from bots-data/balance.json | --state bots-data/state.json] [--write]
 *
 * Без --write лише показує, що зміниться. З --write міняє тільки числа цін у races.json
 * (форматування файлу лишається як було), далі - звичайний коміт і деплой.
 */
import fs from "fs";
import path from "path";
import { ROOT } from "./engine.mjs";
import { parseArgs } from "./train.mjs";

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

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const args = parseArgs(process.argv.slice(2));
  let costs;
  if (args.state) costs = JSON.parse(fs.readFileSync(args.state, "utf8")).overlay?.costs || {};
  else costs = JSON.parse(fs.readFileSync(args.from || path.join(ROOT, "bots-data", "balance.json"), "utf8")).costs || {};
  const file = path.join(ROOT, "game_configs", "races.json");
  const { text, edits, missing } = applyCosts(fs.readFileSync(file, "utf8"), costs);
  for (const e of edits) process.stdout.write(`${e.key.padEnd(22)} ${String(e.from).padStart(6)} -> ${e.to}\n`);
  if (missing.length) process.stdout.write(`Не знайдено в races.json: ${missing.join(", ")}\n`);
  if (args.write) {
    JSON.parse(text); // перевірка, що JSON цілий
    fs.writeFileSync(file, text);
    process.stdout.write(`Записано ${edits.length} цін у game_configs/races.json\n`);
  } else {
    process.stdout.write(`${edits.length} цін зміниться. Додайте --write, щоб записати.\n`);
  }
}
