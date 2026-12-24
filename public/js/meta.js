// Meta progression saved in localStorage: Beat Chips (unlocks + small permanent upgrades) and Resonance (hero talents).
import { CHIP_UPGRADES, CHIP_UNLOCKS, TALENTS, TALENT_COST } from './content.js';
const KEY = 'beatshot.meta.v1';

function fresh() {
  return { chips: 0, resonance: 0, upgrades: { vitality: 0, power: 0, pockets: 0 }, unlocks: [], talents: { riff: {}, echo: {}, kick: {} }, lastHero: 'riff', startGun: 'pistol', runs: 0, wins: 0 };
}

export function loadMeta() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    const m = fresh();
    if (raw && typeof raw === 'object') {
      m.chips = Math.max(0, raw.chips | 0); m.resonance = Math.max(0, raw.resonance | 0);
      Object.assign(m.upgrades, raw.upgrades || {});
      m.unlocks = Array.isArray(raw.unlocks) ? raw.unlocks : [];
      for (const h of ['riff', 'echo', 'kick']) Object.assign(m.talents[h], (raw.talents || {})[h] || {});
      if (['riff', 'echo', 'kick'].includes(raw.lastHero)) m.lastHero = raw.lastHero;
      if (typeof raw.startGun === 'string') m.startGun = raw.startGun;
      m.runs = raw.runs | 0; m.wins = raw.wins | 0;
    }
    return m;
  } catch { return fresh(); }
}
export function saveMeta(m) { try { localStorage.setItem(KEY, JSON.stringify(m)); } catch {} }

export function buyChipUpgrade(m, id) {
  const u = CHIP_UPGRADES.find(x => x.id === id); if (!u) return false;
  const l = m.upgrades[id] || 0; if (l >= u.max) return false;
  const c = u.cost(l); if (m.chips < c) return false;
  m.chips -= c; m.upgrades[id] = l + 1; saveMeta(m); return true;
}
export function buyUnlock(m, id) {
  const u = CHIP_UNLOCKS.find(x => x.id === id); if (!u || m.unlocks.includes(id)) return false;
  if (m.chips < u.cost) return false;
  m.chips -= u.cost; m.unlocks.push(id); saveMeta(m); return true;
}
export function buyTalent(m, hero, id) {
  const t = (TALENTS[hero] || []).find(x => x.id === id); if (!t) return false;
  const l = m.talents[hero][id] || 0; if (l >= 3) return false;
  const c = TALENT_COST(l); if (m.resonance < c) return false;
  m.resonance -= c; m.talents[hero][id] = l + 1; saveMeta(m); return true;
}
export const talentLevel = (m, hero, id) => (m.talents[hero] && m.talents[hero][id]) || 0;
