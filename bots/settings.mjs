/**
 * Умови матчу, на яких вчаться боти: раунди, час бою, золото, дохід, ліміт юнітів.
 *
 * Живуть у стані навчання (state.settings), тож навчання, оцінка (eval.mjs) і переглядач боїв
 * грають за однаковими умовами, а наступний запуск продовжує з тими самими.
 * Задаються прапорцями запуску або відповідями на питання (npm run train -- --ask).
 */
import { GAME_DEFAULTS } from "./engine.mjs";

export const MAX_ROUNDS = 200;

function wholeNumber(min, max) {
  return (text) => {
    const n = Number(text);
    if (!/^\d+$/.test(text) || n < min || n > max) throw new Error(`потрібне ціле число від ${min} до ${max}`);
    return n;
  };
}

function roundRange(text) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(text);
  const lo = m ? +m[1] : 0;
  const hi = m?.[2] !== undefined ? +m[2] : lo;
  if (lo < 1 || hi < lo || hi > MAX_ROUNDS) throw new Error(`потрібне число або діапазон від 1 до ${MAX_ROUNDS}, напр. 12 або 8-16`);
  return text;
}

/** flag - прапорець запуску, key - поле в state.settings */
export const MATCH_PARAMS = [
  { flag: "rounds", key: "rounds", def: "8-16", label: "Раундів у матчі (число або діапазон)", parse: roundRange },
  { flag: "battle-time", key: "maxBattleSeconds", def: 120, label: "Ліміт бою в секундах (0 - до кінця бою)", parse: wholeNumber(0, 1800) },
  { flag: "gold", key: "startingMoney", def: GAME_DEFAULTS.startingMoney, label: "Стартове золото", parse: wholeNumber(0, 1000000) },
  { flag: "income", key: "roundIncome", def: GAME_DEFAULTS.roundIncome, label: "Дохід за раунд", parse: wholeNumber(0, 1000000) },
  { flag: "unit-limit", key: "maxUnitLimit", def: GAME_DEFAULTS.maxUnitLimit, label: "Ліміт юнітів на гравця", parse: wholeNumber(1, 1000) },
  { flag: "mix", key: "mix", def: 50, label: "Скільки % матчів грати на випадкових умовах, щоб боти були універсальними (0 - лише задані)", parse: wholeNumber(0, 100) },
];

/** Лише ті умови, що задані прапорцями; неправильне значення - помилка */
export function settingsFromArgs(args) {
  const out = {};
  for (const p of MATCH_PARAMS) {
    if (args[p.flag] === undefined) continue;
    try {
      out[p.key] = p.parse(String(args[p.flag]));
    } catch (e) {
      throw new Error(`--${p.flag}: ${e.message}`);
    }
  }
  return out;
}

/** Умови зі стану; старі стани мають лише rounds - решта за замовчуванням */
export function fullSettings(settings = {}) {
  return Object.fromEntries(MATCH_PARAMS.map((p) => [p.key, settings[p.key] ?? p.def]));
}

/** Межі кількості раундів у матчі */
export function roundsOf(settings) {
  const [lo, hi = lo] = String(fullSettings(settings).rounds).split("-").map(Number);
  return { lo, hi };
}

/** Параметри playMatch, спільні для всіх матчів з цими умовами */
export function matchOpts(settings) {
  const { startingMoney, roundIncome, maxUnitLimit, maxBattleSeconds } = fullSettings(settings);
  return { settings: { startingMoney, roundIncome, maxUnitLimit }, maxBattleSeconds };
}

/** Випадкові умови кімнати: від бідних коротких матчів до багатих довгих (рівномірно за порядком величини) */
export function randomSettings(rng) {
  const between = (lo, hi) => Math.round(lo * Math.pow(hi / lo, rng()));
  return {
    rounds: String(between(1, 40)),
    maxBattleSeconds: [60, 120, 0][Math.floor(rng() * 3)],
    startingMoney: between(300, 10000),
    roundIncome: between(50, 3000),
    maxUnitLimit: between(10, 300),
  };
}

/** Умови чергового матчу навчання: задані або (mix % матчів) випадкові */
export function nextMatchSettings(settings, rng) {
  return rng() * 100 < fullSettings(settings).mix ? randomSettings(rng) : settings;
}

export function describeSettings(settings) {
  const s = fullSettings(settings);
  const time = s.maxBattleSeconds ? `бій до ${s.maxBattleSeconds} с` : "бій до кінця";
  return `раундів ${s.rounds}, ${time}, старт ${s.startingMoney} золота, дохід ${s.roundIncome}, ліміт ${s.maxUnitLimit} юнітів; ${s.mix}% матчів навчання - на випадкових умовах`;
}
