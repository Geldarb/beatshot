// Settings persisted in localStorage
const KEY = 'beatshot.settings.v1';
const DEFAULTS = { fireMode: 'hold', aimSens: 1.0, quality: 'high', calOffsetMs: 0 };

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    return {
      fireMode: raw.fireMode === 'tap' ? 'tap' : 'hold',
      aimSens: Number.isFinite(raw.aimSens) ? Math.min(2.5, Math.max(0.3, raw.aimSens)) : DEFAULTS.aimSens,
      quality: ['low', 'med', 'high'].includes(raw.quality) ? raw.quality : DEFAULTS.quality,
      calOffsetMs: Number.isFinite(raw.calOffsetMs) ? Math.min(400, Math.max(-400, raw.calOffsetMs)) : 0,
    };
  } catch { return { ...DEFAULTS }; }
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
}
