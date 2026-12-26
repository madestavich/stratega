#!/usr/bin/env node
/**
 * Найкращі навчені боти для гри проти бота в кімнаті: game_configs/bots.json.
 *
 *   node bots/export-bots.mjs [--state bots-data/state.json] [--top 3]
 *
 * З кожної раси (і режиму "Всі раси") беруться боти з найвищим рейтингом, кожен зі своїм героєм,
 * щоб суперники були різні. Тренування на сайт не потрапляє - лише цей файл і game/bot/.
 */
import fs from "fs";
import path from "path";
import { ROOT } from "./engine.mjs";
import { parseArgs } from "./train.mjs";
import { completeGenome } from "../game/bot/bot.js";

const args = parseArgs(process.argv.slice(2));
const state = JSON.parse(fs.readFileSync(path.resolve(args.state || path.join(ROOT, "bots-data", "state.json")), "utf8"));
const top = +(args.top || 3);
const round = (key, v) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v);
const bots = {};
for (const [race, pop] of Object.entries(state.pops)) {
  const heroes = new Set();
  bots[race] = [...pop]
    .sort((a, b) => b.rating - a.rating)
    .filter((m) => !heroes.has(m.genome.hero) && heroes.add(m.genome.hero))
    .slice(0, top)
    .map((m) => completeGenome(m.genome));
}
const file = path.join(ROOT, "game_configs", "bots.json");
fs.writeFileSync(file, JSON.stringify(bots, round) + "\n");
process.stdout.write(`${file}: ${Object.values(bots).flat().length} ботів, ${Math.round(fs.statSync(file).size / 1024)} КБ\n`);
process.exit(0);
