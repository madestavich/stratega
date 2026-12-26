/**
 * Бот у кімнаті: грає за другого гравця. Його хід між раундами (покупки, розстановка, герой,
 * закляття) рахує браузер хоста тим самим кодом, на якому бот навчався (bot.js), і зберігає
 * на сервері так само, як зберігає свій хід людина. Сам бій іде як завжди.
 *
 * Стан бота між раундами лежить у його армії в ключі _bot: { round, turn, genome, startingMoney }.
 */
import { GridManager } from "../../import.js";
import { BATTLEFIELD } from "../battlefield.js";
import { ArmyProgress } from "../progression.js";
import { buildCatalog, mulberry32 } from "./catalog.js";
import { restorePlayer, unitsFromData, armyData, enemyView, playRound, afterBattle, heroIncome } from "./bot.js";

const BOT_SIDE = 2; // хост завжди зліва

/** Каталог і правила гри у вигляді, з яким працює bot.js */
export function createBotEngine(ctx, configLoader, rules) {
  const engine = { cl: configLoader, rules, shared: { ctx }, GridManager, BATTLEFIELD };
  buildCatalog(engine);
  return engine;
}

function chooseGenome(bots, room, engine, rng) {
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const race = room.game_mode === "classic" ? room.race || pick(engine.races) : "all";
  return pick(bots[race]);
}

/**
 * Хід бота. room - відповідь сервера get_bot_turn, bots - навчені боти за расами (bots.json),
 * killedHp - здоров'я юнітів суперника, знищених ботом у минулому бою (досвід героя).
 * Повертає { objects, money, unit_limit } для save_bot_turn.
 */
export function botTurn(engine, room, bots, killedHp, rng) {
  const data = room.objects || {};
  const saved = data._bot;
  // цей раунд уже зіграно: сторінку просто оновили
  if (saved?.round === room.current_round) return { objects: data, money: room.money, unit_limit: room.unit_limit };

  const genome = saved?.genome || chooseGenome(bots, room, engine, rng);
  const startingMoney = saved?.startingMoney ?? room.money;
  const settings = { startingMoney, roundIncome: room.round_income, maxUnitLimit: room.max_unit_limit };
  const hero = ArmyProgress.fromSerialized(data).hero;
  const player = restorePlayer(engine, genome, BOT_SIDE, settings, { data, hero, gold: room.money, bought: room.unit_limit });
  const turn = (saved?.turn || 0) + 1;
  if (saved) {
    player.gold += settings.roundIncome + heroIncome(engine, player, settings.roundIncome);
    afterBattle(engine, player, killedHp, rng);
  }
  playRound(engine, player, { round: turn, settings, view: enemyView(engine, { units: unitsFromData(room.enemy_objects) }), rng });
  return {
    objects: { ...armyData(player), _bot: { round: room.current_round, turn, genome, startingMoney } },
    money: player.gold,
    unit_limit: player.bought,
  };
}

async function request(action, roomId, body = {}) {
  const response = await fetch("../server/room.php", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ action, room_id: roomId, ...body }),
  });
  const result = await response.json();
  if (!result.success) throw new Error(result.error || action);
  return result;
}

const killedHpKey = (roomId) => `bot_round_result_${roomId}`;

/** Запам'ятати результат бою для досвіду героя бота (сторінка перезавантажиться) */
export function rememberBotResult(roomId, killedHp) {
  localStorage.setItem(killedHpKey(roomId), String(Math.round(killedHp)));
}

/** Зіграти хід бота в кімнаті й позначити його готовим */
export async function playBotTurn(gameManager) {
  const roomId = gameManager.objectManager.currentRoomId;
  const [room, bots] = await Promise.all([
    request("get_bot_turn", roomId),
    fetch("/game_configs/bots.json").then((r) => r.json()),
  ]);
  const engine = createBotEngine(gameManager.objectManager.ctx, gameManager.configLoader, gameManager.progressionRules);
  const killedHp = Number(localStorage.getItem(killedHpKey(roomId))) || 0;
  const rng = mulberry32(Math.floor(Math.random() * 2 ** 32));
  await request("save_bot_turn", roomId, botTurn(engine, room, bots, killedHp, rng));
  localStorage.removeItem(killedHpKey(roomId));
}
