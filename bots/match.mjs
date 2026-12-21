/**
 * Матч двох ботів за правилами кімнати: стартове золото, дохід за раунд, ліміт юнітів,
 * досвід і золото героя між раундами. Перемагає той, хто виграв більше раундів.
 */
import { GAME_DEFAULTS, mulberry32 } from "./engine.mjs";
import { newPlayer, playRound, armyData, enemyView, afterBattle, heroIncome } from "./bot.mjs";

export const MATCH_DEFAULTS = { rounds: 10, maxBattleSeconds: 120 };

/**
 * genomeA грає зліва (творець кімнати), genomeB - справа.
 * Повертає { score: [a, b], winner: 0|1|2, rounds: [...], players: [підсумок A, підсумок B] }.
 */
export async function playMatch(engine, genomeA, genomeB, opts = {}) {
  const settings = { ...GAME_DEFAULTS, ...(opts.settings || {}) };
  const rounds = opts.rounds ?? MATCH_DEFAULTS.rounds;
  const rng = mulberry32(opts.seed ?? 1);
  const players = [newPlayer(engine, genomeA, 1, settings), newPlayer(engine, genomeB, 2, settings)];
  const score = [0, 0];
  const history = [];
  let last = null;

  for (let round = 1; round <= rounds; round++) {
    // що кожен бачить про суперника - до покупок цього раунду (ходять одночасно)
    const views = [enemyView(engine, players[1]), enemyView(engine, players[0])];
    const actions = [];
    for (let i = 0; i < 2; i++) {
      const p = players[i];
      if (round > 1) {
        p.gold += settings.roundIncome + heroIncome(engine, p, settings.roundIncome);
        if (last) afterBattle(engine, p, last.killedHp[i], rng);
      }
      // бот не знає, скільки раундів буде (у грі кінця немає) - планує на очікувану кількість
      const plan = opts.expectRounds ?? rounds;
      actions.push(playRound(engine, p, { round, rounds: Math.max(plan, round), settings, view: views[i], rng }));
    }
    const res = await engine.runBattle(armyData(players[0]), armyData(players[1]), {
      maxSeconds: opts.maxBattleSeconds ?? MATCH_DEFAULTS.maxBattleSeconds,
    });
    if (res.winner) score[res.winner - 1]++;
    last = res;
    history.push({
      round,
      winner: res.winner,
      ticks: res.ticks,
      timeout: res.timeout,
      alive: res.alive,
      gold: players.map((p) => p.gold),
      units: players.map((p) => p.units.length),
      actions: opts.verbose ? actions : undefined,
    });
  }
  const winner = score[0] > score[1] ? 1 : score[1] > score[0] ? 2 : 0;
  return {
    score,
    winner,
    rounds: history,
    players: players.map((p) => summary(engine, p)),
  };
}

function summary(engine, p) {
  return {
    id: p.genome.id,
    race: p.race,
    hero: p.hero?.id || null,
    heroLevel: p.hero?.level || 0,
    skills: p.hero?.skills || {},
    spells: p.hero?.spells || [],
    spent: p.spent,
    goldLeft: p.gold,
    units: p.units.length,
    army: armyData(p),
  };
}
