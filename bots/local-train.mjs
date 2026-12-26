#!/usr/bin/env node
/**
 * Безперервне навчання ботів на своєму комп'ютері: усі ядра, поки не зупините.
 *
 *   npm run train                    (або: node bots/local-train.mjs)
 *   npm run train -- --workers 6     (менше ядер, щоб комп'ютер лишався чуйним)
 *
 * Що робить по колу:
 *  - грає матчі на всіх ядрах з підбором балансу (bots/train.mjs), цикл по --cycle хвилин (20);
 *  - після кожного циклу зберігає стан і пише звіт bots-data/report.md і ціни bots-data/balance.json;
 *  - раз на --calibrate-hours годин (6) уточнює калібрування цін за силою (bots/calibrate.mjs).
 * Стан зберігається щохвилини, тож після зупинки чи вимкнення комп'ютера навчання продовжиться з того
 * самого місця. Перший запуск стартує з уже навчених ботів (bots/seed-state.json).
 *
 * Зупинка: Ctrl+C - дограє поточні матчі (кілька секунд) і збереже; повторне Ctrl+C - вийти одразу
 * (втрачається не більше хвилини навчання).
 *
 * Параметри: --workers N (усі ядра), --state файл (bots-data/state.json), --hours N (без обмеження),
 * --cycle N хвилин (20), --calibrate-hours N (6; 0 - не калібрувати), --no-tune (лише вчити ботів),
 * --ask - запитати параметри на старті (так робить bots/train.cmd без параметрів).
 * Умови матчу (запам'ятовуються у стані, наступний запуск бере ті самі): --rounds N або A-B (8-16),
 * --battle-time N секунд (120; 0 - до кінця бою), --gold N (1000), --income N (200), --unit-limit N (40),
 * --mix P (50) - % матчів на випадкових умовах, щоб боти вміли грати на будь-яких.
 */
import fs from "fs";
import os from "os";
import path from "path";
import readline from "readline/promises";
import { fileURLToPath } from "url";
import { ROOT, silenceGameLogs } from "./engine.mjs";
import { parseArgs, train } from "./train.mjs";
import { calibrate } from "./calibrate.mjs";
import { writeReportFiles } from "./report.mjs";
import { MATCH_PARAMS, settingsFromArgs, fullSettings, describeSettings } from "./settings.mjs";

const { print } = silenceGameLogs();
const args = parseArgs(process.argv.slice(2));
const file = path.resolve(args.state || path.join(ROOT, "bots-data", "state.json"));
const workers = Math.max(1, Math.min(+(args.workers || os.cpus().length), os.cpus().length));
const cycle = Math.max(1, +(args.cycle || 20));
const calibrateHours = args["calibrate-hours"] !== undefined ? +args["calibrate-hours"] : 6;
const hours = args.hours ? +args.hours : Infinity;
const tune = !args["no-tune"];

const [major] = process.versions.node.split(".").map(Number);
if (major < 18) {
  print(`Потрібен Node.js 18 або новіший, зараз ${process.versions.node}.`);
  process.exit(1);
}

/** Питання на старті: Enter лишає значення в дужках, неправильна відповідь - питаємо ще раз */
async function askSettings(current) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on("SIGINT", () => process.exit(0));
  print("Умови матчів (Enter - лишити значення в дужках):");
  const out = {};
  for (const p of MATCH_PARAMS) {
    while (out[p.key] === undefined) {
      const text = (await rl.question(`  ${p.label} [${current[p.key]}]: `)).trim();
      try {
        out[p.key] = text ? p.parse(text) : current[p.key];
      } catch (e) {
        print(`    ${e.message}`);
      }
    }
  }
  rl.close();
  return out;
}

let chosen;
try {
  chosen = settingsFromArgs(args);
} catch (e) {
  print(e.message);
  process.exit(1);
}

fs.mkdirSync(path.dirname(file), { recursive: true });
if (!fs.existsSync(file)) {
  fs.copyFileSync(path.join(ROOT, "bots", "seed-state.json"), file);
  print(`Новий стан з навчених ботів: ${path.relative(ROOT, file)}`);
}

const settings = { ...fullSettings(JSON.parse(fs.readFileSync(file, "utf8")).settings), ...chosen };
if (args.ask) Object.assign(settings, await askSettings(settings));
const settingArgs = MATCH_PARAMS.flatMap((p) => [`--${p.flag}`, String(settings[p.key])]);

let stops = 0;
process.on("SIGINT", () => {
  stops++;
  if (stops === 1) {
    globalThis.__botsStop = true;
    print("\nЗупиняюсь: дограю поточні матчі і збережу стан... (ще раз Ctrl+C - вийти одразу)");
  } else {
    print("Вихід без очікування.");
    process.exit(1);
  }
});
process.on("SIGTERM", () => (globalThis.__botsStop = true));

const started = Date.now();
const calMark = path.join(path.dirname(file), ".calibrated");
print(`Навчання: ${workers} ${workers === 1 ? "ядро" : "ядер"}, стан ${path.relative(ROOT, file) || file}${tune ? ", з підбором балансу" : ""}. Ctrl+C - зупинити.`);
print(`Умови: ${describeSettings(settings)}.`);

while (!globalThis.__botsStop && Date.now() - started < hours * 3600 * 1000) {
  const before = JSON.parse(fs.readFileSync(file, "utf8")).matches;
  const t0 = Date.now();
  const minutesLeft = Math.max(1, Math.min(cycle, (hours * 3600 * 1000 - (Date.now() - started)) / 60000));
  const state = await train([
    "--state", file, "--minutes", String(minutesLeft), "--workers", String(workers), "--quiet",
    ...(tune ? ["--tune", "--tune-every", "800"] : []),
    ...settingArgs,
  ]);
  if (!state) {
    print("Інше навчання вже працює з цим файлом стану (bots-data/state.json.lock). Зупиніть його або вкажіть --state інший файл.");
    process.exit(1);
  }
  const secs = (Date.now() - t0) / 1000;
  const n = state.matches - before;
  const { state: s2 } = await writeReportFiles(file);
  const wr = Object.entries(s2.stats.races)
    .map(([r, v]) => [r, v.w / Math.max(1e-9, v.g)])
    .sort((a, b) => b[1] - a[1])
    .map(([r, w]) => `${r} ${Math.round(w * 100)}%`)
    .join(", ");
  const perHour = secs > 0 ? Math.round((n / secs) * 3600) : 0;
  print(`[${new Date().toLocaleTimeString()}] +${n} матчів (${perHour}/год, ${Math.round(perHour / workers)}/год на ядро), усього ${state.matches}. Раси: ${wr || "-"}`);

  if (!globalThis.__botsStop && tune && calibrateHours > 0) {
    const last = fs.existsSync(calMark) ? fs.statSync(calMark).mtimeMs : 0;
    if (Date.now() - last > calibrateHours * 3600 * 1000) {
      print("Калібрування цін за силою (кілька хвилин)...");
      fs.writeFileSync(calMark, new Date().toISOString());
      await calibrate(["--state", file, "--iterations", "2", "--battles", "16", "--workers", String(workers)]);
      await writeReportFiles(file);
    }
  }
}
print(`Збережено: ${path.relative(ROOT, file)}. Звіт: ${path.relative(ROOT, path.join(path.dirname(file), "report.md"))}. Продовжити - та сама команда.`);
process.exit(0);
