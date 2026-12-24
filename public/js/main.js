// App wiring: menus, hero select, meta shops, settings, calibration, HUD, main loop.
import * as THREE from 'three';
import { loadSettings, saveSettings } from './settings.js';
import { BeatAudio } from './audio.js';
import { Input } from './input.js';
import { Renderer } from './render.js';
import { Game } from './game.js';
import { HEROES, GUNS, CHIP_UPGRADES, CHIP_UNLOCKS, TALENTS, TALENT_COST } from './content.js';
import { loadMeta, saveMeta, buyChipUpgrade, buyUnlock, buyTalent } from './meta.js';

const $ = id => document.getElementById(id);
const settings = loadSettings();
const meta = loadMeta();
const audio = new BeatAudio();
audio.setCalibrationMs(settings.calOffsetMs);

const renderer = new Renderer($('gl'));
let autoQuality = settings.quality;
renderer.setQuality(autoQuality);

const input = new Input($('gl'), { stick: $('stick'), knob: $('knob'), fireBtn: $('fireBtn'), jumpBtn: $('jumpBtn'), dashBtn: $('dashBtn') });

// extra action buttons (abilities + swap) and keyboard keys
const actions = { primary: false, secondary: false, swap: false };
function bindAction(btn, key) {
  btn.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); input.isTouch = input.isTouch || e.pointerType !== 'mouse'; btn.classList.add('pressed'); actions[key] = true; try { btn.setPointerCapture(e.pointerId); } catch {} }, { passive: false });
  const rel = () => btn.classList.remove('pressed');
  btn.addEventListener('pointerup', rel); btn.addEventListener('pointercancel', rel);
}
bindAction($('abilPBtn'), 'primary'); bindAction($('abilSBtn'), 'secondary'); bindAction($('swapBtn'), 'swap');
window.addEventListener('keydown', e => {
  if (e.repeat) return;
  if (e.code === 'KeyQ') actions.primary = true;
  if (e.code === 'KeyE') actions.secondary = true;
  if (e.code === 'KeyR') actions.swap = true;
});

// ---- screens ----
const screens = { menu: $('menu'), pause: $('pause'), settings: $('settings'), credits: $('credits'), over: $('over'), heroSel: $('heroSel'), shop: $('shop'), doors: $('doors'), upgrade: $('upgrade'), win: $('win') };
let settingsReturn = 'menu';
function show(name) { for (const k in screens) screens[k].classList.toggle('hidden', k !== name); }
function hideAll() { for (const k in screens) screens[k].classList.add('hidden'); }
function overlay(name, on) { screens[name].classList.toggle('hidden', !on); }

// ---- HUD helpers ----
const popups = $('popups');
const projV = new THREE.Vector3();
let upgradeOpts = [];
const fmtTime = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
function statsHtml(st, won) {
  return `<p>Hero: <b>${HEROES[st.hero].name}</b> · Time: <b>${fmtTime(st.time)}</b></p>
  <p>${won ? 'Rooms cleared: <b>7 + boss</b>' : 'Room reached: <b>' + Math.min(st.room, 7) + (st.room > 7 ? ' (boss)' : '') + '</b>'}</p>
  <p>Kills: <b>${st.kills}</b> · Best combo: <b>${st.bestCombo}</b> · On-beat: <b>${st.acc}%</b></p>
  <p>Earned: <b>${st.chips}</b> Beat Chips · <b>${st.resonance}</b> Resonance</p>`;
}
function bankRun(st, won) {
  meta.chips += st.chips; meta.resonance += st.resonance; meta.runs++; if (won) meta.wins++;
  saveMeta(meta);
}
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
  setCombo(c, streak, X = 4) {
    $('combon').textContent = c;
    const s = $('streak'); s.innerHTML = '';
    const n = streak % X;
    for (let i = 0; i < X; i++) { const d = document.createElement('i'); if (i < n || (streak > 0 && n === 0)) d.className = 'on'; s.appendChild(d); }
  },
  setHp(hp, max, shield = 0, maxShield = 0) {
    $('hp').style.width = Math.max(0, 100 * hp / max) + '%'; $('hptext').textContent = Math.ceil(hp);
    $('shieldwrap').classList.toggle('hidden', !(maxShield > 0));
    if (maxShield > 0) $('shield').style.width = Math.min(100, 100 * shield / maxShield) + '%';
  },
  setWave(w) { $('wave').textContent = 'ROOM ' + w; },
  damage() { const f = $('dmgflash'); f.style.opacity = 1; setTimeout(() => f.style.opacity = 0, 180); },
  banner(t) { const b = $('banner'); b.textContent = t; b.classList.add('show'); clearTimeout(this._bt); this._bt = setTimeout(() => b.classList.remove('show'), 1400); },
  boss(phase, hp, max) {
    $('bossbar').classList.remove('hidden');
    $('bossname').textContent = 'METRONOME MECH · PHASE ' + phase;
    $('bosshp').style.width = Math.max(0, 100 * hp / max) + '%';
    if (hp <= 0) $('bossbar').classList.add('hidden');
  },
  hud(g) {
    const p = g.player;
    this.setHp(p.hp, p.maxHp, p.shield, p.maxShield);
    $('wave').textContent = g.room > 7 ? 'BOSS' : 'ROOM ' + Math.max(1, g.room) + ' / 7';
    const gun = g.gun;
    const other = g.guns[1 - g.gunIdx];
    $('guninfo').textContent = gun.name + (other ? '  ⇄ ' + GUNS[other.id].name : '') + '  ·  ◆ ' + g.runChips;
    const hero = g.hero;
    const pb = $('abilPBtn'), sb = $('abilSBtn');
    pb.innerHTML = hero.primary.name.toUpperCase() + (g.abil.p > 0 ? '<small>' + Math.ceil(g.abil.p) + '</small>' : '');
    sb.innerHTML = hero.secondary.name.toUpperCase() + (g.abil.s > 0 ? '<small>' + Math.ceil(g.abil.s) + '</small>' : '');
    pb.classList.toggle('cd', g.abil.p > 0); sb.classList.toggle('cd', g.abil.s > 0);
    $('swapBtn').style.opacity = g.guns[1] ? 1 : 0.4;
    const b = [];
    if (g.buffs.amp > 0) b.push('AMP UP ' + Math.ceil(g.buffs.amp) + 's');
    if (g.buffs.delay > 0) b.push('DELAY ' + Math.ceil(g.buffs.delay) + 's');
    if (g.buffs.beatDmg > 0) b.push('BEAT BOOST');
    if (p.iframes > 0) b.push('INVULNERABLE');
    $('buffs').textContent = b.join(' · ');
  },
  doors(list) {
    if (!list) { overlay('doors', false); return; }
    const c = $('doorCards'); c.innerHTML = '';
    for (const d of list) {
      const b = document.createElement('button');
      b.className = 'card'; b.dataset.door = d.i;
      b.innerHTML = `<div class="k">Door ${d.i + 1}</div><div class="big" style="color:#${d.color.toString(16).padStart(6, '0')}">${d.label}</div><p>${d.desc}</p>`;
      b.addEventListener('click', () => game.chooseDoor(d.i));
      c.appendChild(b);
    }
    overlay('doors', true);
  },
  upgrade(opts) {
    if (!opts) { overlay('upgrade', false); upgradeOpts = []; return; }
    upgradeOpts = opts;
    const c = $('upCards'); c.innerHTML = '';
    opts.forEach((o, i) => {
      const b = document.createElement('button');
      b.className = 'card'; b.dataset.up = i;
      const k = o.kind === 'tree' ? HEROES[game.heroId].name + ' · ' + o.treeName + ' tree · ' + o.level + '/' + o.max : 'Stat boost';
      b.innerHTML = `<div class="k">${k}</div><h3>${o.name}</h3><p>${o.desc}</p>`;
      b.addEventListener('click', () => game.pickUpgrade(upgradeOpts[i]));
      c.appendChild(b);
    });
    overlay('upgrade', true);
    input.reset();
  },
  gameOver(st) {
    bankRun(st, false);
    $('overStats').innerHTML = statsHtml(st, false);
    overlay('doors', false); overlay('upgrade', false);
    show('over');
    input.enabled = false; input.reset();
    document.exitPointerLock?.();
  },
  win(st) {
    bankRun(st, true);
    $('winStats').innerHTML = statsHtml(st, true);
    overlay('doors', false); overlay('upgrade', false);
    show('win');
    input.enabled = false; input.reset();
    document.exitPointerLock?.();
  },
};
const game = new Game(renderer, audio, settings, ui, meta);

function startRun() {
  audio.ensure();
  if (audio.running && audio.calOnly) audio.stop();
  if (!audio.running) audio.start();
  audio.resume();
  audio.setIntensity(0);
  const sg = meta.startGun === 'pistol' || meta.unlocks.includes(meta.startGun) ? meta.startGun : 'pistol';
  game.start(meta.lastHero, sg);
  hideAll();
  $('bossbar').classList.add('hidden');
  $('hud').classList.remove('hidden');
  ui.setCombo(0, 0); ui.hud(game);
  input.enabled = true; input.reset();
  tryLockLandscape();
}

function pauseGame() {
  if (game.state !== 'playing' && game.state !== 'doors') return;
  game.prevState = game.state;
  game.state = 'paused'; audio.pause(); input.enabled = false; input.reset();
  document.exitPointerLock?.();
  show('pause');
}
function resumeGame() {
  if (game.state !== 'paused') return;
  audio.resume(); game.state = game.prevState || 'playing'; input.enabled = true; hideAll();
  if (game.state === 'doors') overlay('doors', true);
}
function quitToMenu() {
  game.state = 'menu'; audio.stop(); input.enabled = false; input.reset();
  $('hud').classList.add('hidden'); show('menu');
}

// START goes to hero select
$('startBtn').addEventListener('click', () => openHeroSelect());
$('retryBtn').addEventListener('click', startRun);
$('winRetryBtn').addEventListener('click', startRun);
$('overMenuBtn').addEventListener('click', quitToMenu);
$('winMenuBtn').addEventListener('click', quitToMenu);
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
    if (game.state === 'playing' || game.state === 'doors') pauseGame(); else if (game.state === 'paused' && !screens.pause.classList.contains('hidden')) resumeGame();
  }
});
document.addEventListener('pointerlockchange', () => {
  if (!document.pointerLockElement && game.state === 'playing' && !input.isTouch) pauseGame();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && (game.state === 'playing' || game.state === 'doors')) pauseGame(); });

// ---- hero select + talents ----
let selHero = meta.lastHero;
function openHeroSelect() { selHero = meta.lastHero; renderHeroSelect(); show('heroSel'); }
function renderHeroSelect() {
  $('resCount').textContent = 'Resonance: ' + meta.resonance + ' · tap a hero to pick, spend Resonance on their talents';
  const c = $('heroCards'); c.innerHTML = '';
  for (const id of ['riff', 'echo', 'kick']) {
    const h = HEROES[id];
    const el = document.createElement('div');
    el.className = 'card' + (id === selHero ? ' sel' : ''); el.dataset.hero = id;
    let html = `<h3 style="color:${h.color}">${h.name}</h3><div class="k">${h.role}</div>
      <p><b>Passive · ${h.passive.name}:</b> ${h.passive.desc}</p>
      <p><b>Primary · ${h.primary.name}:</b> ${h.primary.desc}</p>
      <p><b>Secondary · ${h.secondary.name}:</b> ${h.secondary.desc}</p><div>`;
    for (const t of TALENTS[id]) {
      const l = meta.talents[id][t.id] || 0;
      const cost = TALENT_COST(l);
      html += `<button class="talent" data-talent="${t.id}" ${l >= 3 || meta.resonance < cost ? 'disabled' : ''} title="${t.desc}">${t.name} ${l}/3${l < 3 ? ' · ' + cost + '◆' : ' MAX'}</button>`;
    }
    html += '</div>';
    el.innerHTML = html;
    el.addEventListener('click', ev => {
      const tb = ev.target.closest('[data-talent]');
      if (tb) { if (buyTalent(meta, id, tb.dataset.talent)) renderHeroSelect(); return; }
      selHero = id; meta.lastHero = id; saveMeta(meta); renderHeroSelect();
    });
    c.appendChild(el);
  }
  // starting gun
  const row = $('startGunRow');
  const opts = ['pistol', ...meta.unlocks.filter(u => GUNS[u])];
  if (!opts.includes(meta.startGun)) meta.startGun = 'pistol';
  row.innerHTML = '<label>Starting gun</label><div class="seg">' + opts.map(g => `<button class="segbtn ${meta.startGun === g ? 'on' : ''}" data-sg="${g}">${GUNS[g].name}</button>`).join('') + '</div>';
  row.querySelectorAll('[data-sg]').forEach(b => b.addEventListener('click', () => { meta.startGun = b.dataset.sg; saveMeta(meta); renderHeroSelect(); }));
}
$('heroesBtn').addEventListener('click', openHeroSelect);
$('heroGoBtn').addEventListener('click', () => { meta.lastHero = selHero; saveMeta(meta); startRun(); });
$('heroBack').addEventListener('click', () => show('menu'));

// ---- Beat Chips shop ----
function renderShop() {
  $('chipCount').textContent = 'Beat Chips: ' + meta.chips + ' · Runs: ' + meta.runs + ' · Wins: ' + meta.wins;
  const L = $('shopList'); L.innerHTML = '';
  const add = (title, desc, btnText, disabled, fn, data) => {
    const d = document.createElement('div'); d.className = 'item';
    d.innerHTML = `<div><b>${title}</b><br><span class="muted">${desc}</span></div><button class="btn" ${disabled ? 'disabled' : ''} ${data}>${btnText}</button>`;
    d.querySelector('button').addEventListener('click', () => { fn(); renderShop(); });
    L.appendChild(d);
  };
  for (const u of CHIP_UPGRADES) {
    const l = meta.upgrades[u.id] || 0;
    add(`${u.name} ${l}/${u.max}`, u.desc, l >= u.max ? 'MAX' : u.cost(l) + ' chips', l >= u.max || meta.chips < u.cost(l), () => buyChipUpgrade(meta, u.id), `data-buy="${u.id}"`);
  }
  for (const u of CHIP_UNLOCKS) {
    const got = meta.unlocks.includes(u.id);
    add(u.name, u.desc, got ? 'UNLOCKED' : u.cost + ' chips', got || meta.chips < u.cost, () => buyUnlock(meta, u.id), `data-buy="${u.id}"`);
  }
}
$('shopBtn').addEventListener('click', () => { renderShop(); show('shop'); });
$('shopBack').addEventListener('click', () => show('menu'));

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

// ---- calibration ----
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
  calTaps.push(audio.getRawDeltaMs());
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
  if (portrait && (game.state === 'playing' || game.state === 'doors')) pauseGame();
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

  fpsAcc += dt; fpsFrames++;
  if (fpsAcc >= 1) {
    const fps = fpsFrames / fpsAcc; fpsAcc = 0; fpsFrames = 0;
    if (game.state === 'playing' && fps < 45) lowFpsSeconds++; else lowFpsSeconds = Math.max(0, lowFpsSeconds - 1);
    if (lowFpsSeconds >= 3 && autoQuality !== 'low') { autoQuality = autoQuality === 'high' ? 'med' : 'low'; renderer.setQuality(autoQuality); lowFpsSeconds = 0; }
  }

  if (game.state === 'playing' || game.state === 'doors') {
    const cmd = {
      move: input.getMove(), look: input.consumeLook(), touch: input.isTouch,
      fireHeld: input.isFiring(), firePressed: input.firePressed, jump: input.jumpPressed, dash: input.dashPressed,
      primary: actions.primary, secondary: actions.secondary, swap: actions.swap,
    };
    input.firePressed = false; input.jumpPressed = false; input.dashPressed = false;
    actions.primary = actions.secondary = actions.swap = false;
    game.update(dt, cmd);
  } else {
    input.consumeLook(); input.firePressed = false;
    actions.primary = actions.secondary = actions.swap = false;
  }

  let pulse = 0, beatNum = 0, inWindow = false;
  if (audio.running && audio.ctx && audio.ctx.state === 'running') {
    const bi = audio.getBeatInfo();
    beatNum = bi.beatNum; inWindow = bi.inWindow;
    pulse = Math.exp(-bi.phase * 5.5);
  } else if (game.state === 'menu') {
    pulse = 0.3 + 0.3 * Math.sin(now / 400);
  }
  game.beatPulse = pulse;
  renderer.updateBeat(pulse, beatNum);
  const scale = 0.75 + 0.55 * (1 - pulse);
  ring.style.transform = `scale(${scale.toFixed(3)})`;
  ring.classList.toggle('beat', inWindow);

  if (game.state === 'menu') {
    renderer.camera.position.set(0, 1.8, 14);
    renderer.camera.rotation.set(-0.05, Math.sin(now / 6000) * 0.35, 0);
  }
  renderer.render();
}
requestAnimationFrame(frame);

// debug hook for automated tests
window.__beatshot = {
  version: 'v0.1.0',
  get state() { return game.state; },
  debug: () => game.debug(),
  beatInfo: () => audio.getBeatInfo(),
  audioNow: () => audio.now(),
  scheduledBeats: () => audio.scheduledBeats.slice(),
  anchor: () => audio.anchorTime,
  tempoLog: () => audio.tempoLog.slice(),
  beatMap: () => audio.beats.slice(),
  meta: () => JSON.parse(JSON.stringify(meta)),
  game,
  setCombo: (c) => { game.combo = c; audio.setIntensity(c); ui.setCombo(c, game.streak); },
  settings: () => ({ ...settings }),
  clearEnemies: () => { for (const e of game.enemies) if (e.type !== 'boss') game.scene.remove(e.mesh.group); game.enemies = game.enemies.filter(e => e.type === 'boss'); for (const p of game.projectiles) game.scene.remove(p.mesh); game.projectiles = []; game.toSpawn = []; },
  killPlayer: () => { game.player.hurtCd = 0; game.player.iframes = 0; game.player.shield = 0; game.hurtPlayer(9999); },
  aimAt: (i = 0, weak = true) => {
    const e = game.enemies.filter(x => x.alive)[i]; if (!e) return false;
    const core = e.mesh.core.getWorldPosition(new THREE.Vector3());
    const dx = core.x - game.player.x, dz = core.z - game.player.z;
    game.player.yaw = Math.atan2(-dx, -dz);
    game.player.pitch = Math.atan2(core.y - (game.player.y + 1.65), Math.hypot(dx, dz));
    game.updateCamera(); return true;
  },
  // autoplay bot: aims at the nearest enemy (boss core), fires on the beat, strafes, uses abilities
  autoplay(on) {
    clearInterval(this._bot);
    if (!on) { input.keys.clear(); input.mouseFire = false; return; }
    let strafeDir = 1, lastStrafe = 0;
    this._bot = setInterval(() => {
      const g = game;
      if (g.state === 'doors') { const i = Math.max(0, g.doors.findIndex(d => d.kind === 'upgrade')); g.chooseDoor(i); return; }
      if (g.state === 'upgrade') { const b = document.querySelector('#upCards .card'); b?.click(); return; }
      if (g.state !== 'playing') return;
      g.player.hp = Math.max(g.player.hp, 60); // bot can't die; death path tested separately
      const alive = g.enemies.filter(e => e.alive);
      if (!alive.length) return;
      alive.sort((a, b) => Math.hypot(a.x - g.player.x, a.z - g.player.z) - Math.hypot(b.x - g.player.x, b.z - g.player.z));
      const e = alive.find(x => x.type === 'boss') || alive[0];
      const core = e.mesh.core.getWorldPosition(new THREE.Vector3());
      const dx = core.x - g.player.x, dz = core.z - g.player.z;
      g.player.yaw = Math.atan2(-dx, -dz);
      g.player.pitch = Math.atan2(core.y - (g.player.y + 1.65), Math.hypot(dx, dz));
      const bi = audio.getBeatInfo();
      if (Math.abs(bi.deltaMs) < 60 && g.fireCd <= 0) { input.mouseFire = true; setTimeout(() => { input.mouseFire = false; }, 30); }
      if (performance.now() - lastStrafe > 1500) { strafeDir *= -1; lastStrafe = performance.now(); input.keys.delete('KeyA'); input.keys.delete('KeyD'); input.keys.add(strafeDir > 0 ? 'KeyA' : 'KeyD'); }
      if (Math.random() < 0.05) actions.primary = true;
      if (Math.random() < 0.04) actions.secondary = true;
    }, 30);
  },
  errors: [],
};
window.addEventListener('error', e => window.__beatshot.errors.push(String(e.message)));
