// App wiring: menus, settings, calibration, HUD, main loop.
import * as THREE from 'three';
import { loadSettings, saveSettings } from './settings.js';
import { BeatAudio, BEAT_WINDOW_MS } from './audio.js';
import { Input } from './input.js';
import { Renderer } from './render.js';
import { Game } from './game.js';

const $ = id => document.getElementById(id);
const settings = loadSettings();
const audio = new BeatAudio();
audio.setCalibrationMs(settings.calOffsetMs);

const renderer = new Renderer($('gl'));
let autoQuality = settings.quality;
renderer.setQuality(autoQuality);

const input = new Input($('gl'), { stick: $('stick'), knob: $('knob'), fireBtn: $('fireBtn'), jumpBtn: $('jumpBtn'), dashBtn: $('dashBtn') });

// ---- HUD helpers ----
const popups = $('popups');
const projV = new THREE.Vector3();
const ui = {
  popup(worldPos, text, kind) {
    projV.copy(worldPos).project(renderer.camera);
    if (projV.z > 1) return;
    const el = document.createElement('div');
    el.className = 'pop' + (kind === 'perfect' ? ' big' : '');
    el.textContent = text;
    el.style.color = kind === 'perfect' ? '#ffd23f' : kind === 'crit' ? '#3ff0ff' : kind === 'weak' ? '#ff9a2a' : kind === 'ric' ? '#ffb347' : '#ffffff';
    el.style.left = ((projV.x * 0.5 + 0.5) * 100 + (Math.random() * 6 - 3)) + '%';
    el.style.top = ((-projV.y * 0.5 + 0.5) * 100 - 3) + '%';
    popups.appendChild(el);
    setTimeout(() => el.remove(), 720);
  },
  setCombo(c, streak) {
    $('combon').textContent = c;
    const s = $('streak'); s.innerHTML = '';
    const n = streak % 4;
    for (let i = 0; i < 4; i++) { const d = document.createElement('i'); if (i < n || (streak > 0 && n === 0)) d.className = 'on'; s.appendChild(d); }
  },
  setHp(hp, max) { $('hp').style.width = Math.max(0, 100 * hp / max) + '%'; $('hptext').textContent = Math.ceil(hp); },
  setWave(w) { $('wave').textContent = 'WAVE ' + w; },
  damage() { const f = $('dmgflash'); f.style.opacity = 1; setTimeout(() => f.style.opacity = 0, 180); },
  banner(t) { const b = $('banner'); b.textContent = t; b.classList.add('show'); clearTimeout(this._bt); this._bt = setTimeout(() => b.classList.remove('show'), 1400); },
  gameOver(wave, best, acc) {
    $('overWave').textContent = wave; $('overCombo').textContent = best; $('overAcc').textContent = acc + '%';
    show('over');
    input.enabled = false; input.reset();
    document.exitPointerLock?.();
  },
};
const game = new Game(renderer, audio, settings, ui);

// ---- screens ----
const screens = { menu: $('menu'), pause: $('pause'), settings: $('settings'), credits: $('credits'), over: $('over') };
let settingsReturn = 'menu';
function show(name) { for (const k in screens) screens[k].classList.toggle('hidden', k !== name); }
function hideAll() { for (const k in screens) screens[k].classList.add('hidden'); }

function startRun() {
  audio.ensure();
  if (audio.running && audio.calOnly) audio.stop();
  if (!audio.running) audio.start();
  audio.resume();
  game.start();
  hideAll();
  $('hud').classList.remove('hidden');
  ui.setHp(100, 100); ui.setCombo(0, 0); ui.setWave(1);
  input.enabled = true; input.reset();
  tryLockLandscape();
}

function pauseGame() {
  if (game.state !== 'playing') return;
  game.state = 'paused'; audio.pause(); input.enabled = false; input.reset();
  document.exitPointerLock?.();
  show('pause');
}
function resumeGame() {
  if (game.state !== 'paused') return;
  audio.resume(); game.state = 'playing'; input.enabled = true; hideAll();
}
function quitToMenu() {
  game.state = 'menu'; audio.stop(); input.enabled = false; input.reset();
  $('hud').classList.add('hidden'); show('menu');
}

$('startBtn').addEventListener('click', startRun);
$('retryBtn').addEventListener('click', startRun);
$('overMenuBtn').addEventListener('click', quitToMenu);
$('pauseBtn').addEventListener('click', pauseGame);
$('resumeBtn').addEventListener('click', resumeGame);
$('quitBtn').addEventListener('click', quitToMenu);
$('menuSettingsBtn').addEventListener('click', () => { settingsReturn = 'menu'; refreshSettingsUI(); show('settings'); });
$('pauseSettingsBtn').addEventListener('click', () => { settingsReturn = 'pause'; refreshSettingsUI(); show('settings'); });
$('settingsBack').addEventListener('click', () => { stopCalibration(); show(settingsReturn); });
$('creditsBtn').addEventListener('click', () => show('credits'));
$('creditsBack').addEventListener('click', () => show('menu'));
window.addEventListener('keydown', e => {
  if (e.code === 'Escape' || e.code === 'KeyP') {
    if (game.state === 'playing') pauseGame(); else if (game.state === 'paused' && !screens.pause.classList.contains('hidden')) resumeGame();
  }
});
document.addEventListener('pointerlockchange', () => {
  // losing pointer lock on desktop pauses
  if (!document.pointerLockElement && game.state === 'playing' && !input.isTouch) pauseGame();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && game.state === 'playing') pauseGame(); });

// ---- settings UI ----
function refreshSettingsUI() {
  document.querySelectorAll('[data-fire]').forEach(b => b.classList.toggle('on', b.dataset.fire === settings.fireMode));
  document.querySelectorAll('[data-q]').forEach(b => b.classList.toggle('on', b.dataset.q === settings.quality));
  $('sens').value = settings.aimSens; $('sensVal').textContent = settings.aimSens.toFixed(1) + 'x';
  $('calVal').textContent = settings.calOffsetMs ? `(${settings.calOffsetMs > 0 ? '+' : ''}${Math.round(settings.calOffsetMs)} ms)` : '(0 ms)';
}
document.querySelectorAll('[data-fire]').forEach(b => b.addEventListener('click', () => { settings.fireMode = b.dataset.fire; saveSettings(settings); refreshSettingsUI(); }));
document.querySelectorAll('[data-q]').forEach(b => b.addEventListener('click', () => { settings.quality = b.dataset.q; autoQuality = settings.quality; renderer.setQuality(autoQuality); saveSettings(settings); refreshSettingsUI(); }));
$('sens').addEventListener('input', e => { settings.aimSens = parseFloat(e.target.value); saveSettings(settings); refreshSettingsUI(); });
$('calReset').addEventListener('click', () => { settings.calOffsetMs = 0; audio.setCalibrationMs(0); saveSettings(settings); refreshSettingsUI(); });

// ---- calibration: tap along 8 times; offset = median of (tap time - nearest beat) ----
let calTaps = [], calibrating = false, calWasRunning = false;
function startCalibration() {
  audio.ensure();
  calWasRunning = audio.running && !audio.calOnly;
  if (!calWasRunning) { audio.stop(); audio.start({ calOnly: true }); }
  audio.resume();
  calibrating = true; calTaps = [];
  $('calBox').classList.remove('hidden');
  $('calMsg').textContent = 'Tap the pad in time with the beat, 8 times.';
  $('calCount').textContent = '0 / 8';
}
function stopCalibration() {
  if (!calibrating) return;
  calibrating = false;
  $('calBox').classList.add('hidden');
  if (!calWasRunning && game.state !== 'paused') audio.stop();
}
$('calBtn').addEventListener('click', () => { if (calibrating) stopCalibration(); else startCalibration(); });
$('calPad').addEventListener('pointerdown', e => {
  e.preventDefault();
  if (!calibrating) return;
  const d = audio.getRawDeltaMs();
  if (calTaps.length === 0 && Math.abs(d) > 250) { /* first tap may be a start */ }
  calTaps.push(d);
  $('calCount').textContent = calTaps.length + ' / 8';
  audio.sfxHit(false);
  if (calTaps.length >= 8) {
    const sorted = [...calTaps].sort((a, b) => a - b);
    const med = (sorted[3] + sorted[4]) / 2;
    settings.calOffsetMs = Math.round(Math.max(-400, Math.min(400, med)));
    audio.setCalibrationMs(settings.calOffsetMs);
    saveSettings(settings);
    $('calMsg').textContent = `Saved offset: ${settings.calOffsetMs > 0 ? '+' : ''}${settings.calOffsetMs} ms`;
    $('calCount').textContent = 'Done';
    refreshSettingsUI();
    setTimeout(stopCalibration, 1600);
  }
});

// ---- fullscreen + orientation ----
const fsBtn = $('fsBtn');
if (document.documentElement.requestFullscreen) {
  fsBtn.classList.remove('hidden');
  fsBtn.addEventListener('click', () => { document.documentElement.requestFullscreen().catch(() => {}); tryLockLandscape(); });
}
function tryLockLandscape() { try { screen.orientation?.lock?.('landscape').catch(() => {}); } catch {} }
function checkRotate() {
  const portrait = window.innerHeight > window.innerWidth && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
  $('rotate').classList.toggle('hidden', !portrait);
  if (portrait && game.state === 'playing') pauseGame();
}
window.addEventListener('resize', checkRotate); checkRotate();

// ---- service worker / update prompt ----
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('/sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => { if (nw.state === 'installed' && navigator.serviceWorker.controller) $('update').classList.remove('hidden'); });
    });
  }).catch(() => {});
}
$('reloadBtn').addEventListener('click', () => location.reload());

// ---- main loop ----
let last = performance.now();
let fpsAcc = 0, fpsFrames = 0, lowFpsSeconds = 0;
const ring = $('ring');
function frame(now) {
  requestAnimationFrame(frame);
  let dt = Math.min(0.05, (now - last) / 1000); last = now;

  // auto quality: if FPS stays low, drop a level
  fpsAcc += dt; fpsFrames++;
  if (fpsAcc >= 1) {
    const fps = fpsFrames / fpsAcc; fpsAcc = 0; fpsFrames = 0;
    if (game.state === 'playing' && fps < 45) lowFpsSeconds++; else lowFpsSeconds = Math.max(0, lowFpsSeconds - 1);
    if (lowFpsSeconds >= 3 && autoQuality !== 'low') { autoQuality = autoQuality === 'high' ? 'med' : 'low'; renderer.setQuality(autoQuality); lowFpsSeconds = 0; }
  }

  if (game.state === 'playing') {
    const cmd = {
      move: input.getMove(), look: input.consumeLook(), touch: input.isTouch,
      fireHeld: input.isFiring(), firePressed: input.firePressed, jump: input.jumpPressed, dash: input.dashPressed,
    };
    input.firePressed = false; input.jumpPressed = false; input.dashPressed = false;
    game.update(dt, cmd);
  } else {
    input.consumeLook(); input.firePressed = false;
  }

  // beat visuals from the audio clock
  let pulse = 0, beatNum = 0, inWindow = false;
  if (audio.running && audio.ctx && audio.ctx.state === 'running') {
    const bi = audio.getBeatInfo();
    beatNum = bi.beatNum; inWindow = bi.inWindow;
    const since = bi.phase; // 0..1 since last beat
    pulse = Math.exp(-since * 5.5);
  } else if (game.state === 'menu') {
    pulse = 0.3 + 0.3 * Math.sin(now / 400);
  }
  game.beatPulse = pulse;
  renderer.updateBeat(pulse, beatNum);
  const scale = 0.75 + 0.55 * (1 - pulse); // ring shrinks toward the dot, hits smallest on the beat
  ring.style.transform = `scale(${scale.toFixed(3)})`;
  ring.classList.toggle('beat', inWindow);

  if (game.state === 'menu') {
    // slow menu camera drift
    renderer.camera.position.set(0, 1.8, 14);
    renderer.camera.rotation.set(-0.05, Math.sin(now / 6000) * 0.35, 0);
  }
  renderer.render();
}
requestAnimationFrame(frame);

// debug hook for automated tests
window.__beatshot = {
  version: 'v0.0.2',
  get state() { return game.state; },
  debug: () => game.debug(),
  beatInfo: () => audio.getBeatInfo(),
  audioNow: () => audio.now(),
  scheduledBeats: () => audio.scheduledBeats.slice(),
  anchor: () => audio.anchorTime,
  tempoLog: () => audio.tempoLog.slice(),
  beatMap: () => audio.beats.slice(),
  setCombo: (c) => { game.combo = c; audio.setIntensity(c); ui.setCombo(c, game.streak); },
  settings: () => ({ ...settings }),
  clearEnemies: () => { for (const e of game.enemies) game.scene.remove(e.mesh.group); game.enemies = []; for (const p of game.projectiles) game.scene.remove(p.mesh); game.projectiles = []; game.toSpawn = []; },
  killPlayer: () => { game.player.hurtCd = 0; game.hurtPlayer(9999); },
  aimAt: (i = 0) => {
    const e = game.enemies[i]; if (!e) return false;
    const dx = e.x - game.player.x, dz = e.z - game.player.z;
    game.player.yaw = Math.atan2(-dx, -dz);
    const coreY = e.type === 'drone' ? 1.8 : 1.25;
    const dist = Math.hypot(dx, dz) - (e.type === 'drone' ? 0 : 0.33);
    game.player.pitch = Math.atan2(coreY - (game.player.y + 1.65), dist);
    game.updateCamera(); return true;
  },
  errors: [],
};
window.addEventListener('error', e => window.__beatshot.errors.push(String(e.message)));
