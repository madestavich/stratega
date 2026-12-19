/**
 * Атака проти захисту, як у Heroes 3: кожне очко атаки понад захист цілі дає +5% шкоди
 * (до +300%), кожне очко захисту понад атаку знімає 2,5% шкоди (до −70%).
 * Атака й захист героя додаються до атаки й захисту кожного його юніта.
 */
export function attackDefenseMultiplier(attack = 0, defense = 0) {
  const diff = (attack || 0) - (defense || 0);
  if (diff >= 0) return 1 + 0.05 * Math.min(diff, 60);
  return 1 - 0.025 * Math.min(-diff, 28);
}
