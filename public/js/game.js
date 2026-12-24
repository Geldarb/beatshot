// Game state + simulation. No DOM: talks to the audio beat clock, input commands and the renderer scene.
// The run state lives here as plain data so a server could own it later (no networking yet).
import * as THREE from 'three';
import { buildRusher, buildShooter, buildTank, buildBoss, buildProjectile, buildDoor, buildWall, buildGrenade, buildDecoy, buildRingFx, makeGlow } from './render.js';
import { BEAT_WINDOW_MS } from './audio.js';
import { GUNS, HEROES, STAT_UPGRADES, PERKS } from './content.js';
import { talentLevel } from './meta.js';

const PLAYER_SPEED = 6.2;
const GRAVITY = 22;
const EYE = 1.65;
export const ROOMS = 7;

const R = 'rusher', S = 'shooter', T = 'tank';
const ROOM_WAVES = [
  [[R, R, R, R, R], [R, R, R, S]],
  [[R, R, R, S, S], [R, R, R, R, S, S]],
  [[R, R, R, T, S], [R, R, S, S, T], [R, R, R, S]],
  [[R, R, S, S, T], [R, R, R, S, T], [R, R, S, S, R]],
  [[R, R, R, S, T], [R, R, S, S, T], [R, R, R, S, T]],
  [[R, R, S, S, T, T], [R, R, R, S, S, T], [R, R, S, S, T]],
  [[R, R, R, S, T], [R, R, S, S, T, T], [R, R, R, S, S, T]],
];

const DOOR_INFO = {
  upgrade: { label: 'UPGRADE', desc: 'Pick 1 of 3 hero upgrades', color: 0x3ff0ff },
  gun: { label: 'GUN', desc: 'A new gun for your slots', color: 0xffb347 },
  chips: { label: 'BEAT CHIPS', desc: '+15 Beat Chips', color: 0xffe14f },
  heal: { label: 'HEAL', desc: 'Restore 35 health', color: 0x5dff8a },
  perk: { label: 'RARE PERK', desc: 'A rare rhythm perk', color: 0xff3fd0 },
};

export class Game {
  constructor(renderer, audio, settings, ui, meta) {
    this.r = renderer; this.audio = audio; this.settings = settings; this.ui = ui; this.meta = meta;
    this.scene = renderer.scene; this.camera = renderer.camera;
    this.state = 'menu'; // menu | playing | doors | upgrade | paused | over | won
    this.enemies = []; this.projectiles = []; this.tracers = []; this.effects = []; this.doors = []; this.timers = [];
    this.raycaster = new THREE.Raycaster();
    this.shotsLog = [];
    this.heroId = 'riff';
    this.beatPulse = 0;
    this.resetRun('riff');
  }

  // ---------- run setup ----------
  resetRun(heroId, startGun = 'pistol') {
    for (const e of this.enemies) this.scene.remove(e.mesh.group);
    for (const p of this.projectiles) this.scene.remove(p.mesh);
    for (const t of this.tracers) this.scene.remove(t.line);
    for (const f of this.effects) this.scene.remove(f.obj);
    for (const d of this.doors) this.scene.remove(d.mesh);
    this.clearExtras();
    this.enemies = []; this.projectiles = []; this.tracers = []; this.effects = []; this.doors = []; this.timers = [];
    this.heroId = heroId; this.hero = HEROES[heroId];
    const m = this.meta, tl = id => talentLevel(m, heroId, id);
    const maxHp = 100 + 8 * (m.upgrades.vitality || 0) + (heroId === 'kick' ? 30 + 10 * tl('hp') : 0);
    this.player = {
      x: 0, z: 12, y: 0, vy: 0, yaw: 0, pitch: 0, hp: maxHp, maxHp,
      shield: heroId === 'kick' ? 30 + 10 * tl('shield') : 0, maxShield: heroId === 'kick' ? 30 + 10 * tl('shield') : 0,
      dashT: 0, dashCd: 0, dashDir: new THREE.Vector3(), hurtCd: 0, iframes: 0,
    };
    this.mods = { dmg: 1 + 0.04 * (m.upgrades.power || 0) + 0.05 * tl('dmg'), rate: 1, speed: 1 + 0.04 * tl('speed'), dash: 1, crit: 1, cd: 1 - 0.06 * tl('cd'), weak: 1 + 0.10 * tl('weak') };
    this.talent = { bass: tl('bass'), combo: tl('combo') };
    this.tree = { primary: [0, 0, 0], secondary: [0, 0, 0], passive: [0, 0, 0] };
    this.guns = [{ id: startGun, perk: null }, null];
    this.gunIdx = 0;
    this.perks = new Set();
    this.room = 0; this.waveIdx = 0; this.waves = []; this.toSpawn = []; this.spawnTimer = 0; this.roomDelay = 0; this.roomActive = false;
    this.combo = 0; this.bestCombo = 0; this.misses = 0; this.streak = 0;
    this.shots = 0; this.onBeatShots = 0; this.kills = 0;
    this.runChips = 10 * (m.upgrades.pockets || 0); this.runRes = 0;
    this.fireCd = 0; this.time = 0; this.beatCount = 0;
    this.abil = { p: 0, s: 0 };
    this.buffs = { amp: 0, delay: 0, beatDmg: 0 };
    this.boss = null; this.upgradesTaken = [];
    this.updateCamera();
    this.ui.hud?.(this);
  }

  clearExtras() {
    for (const k of ['grenades', 'walls', 'decoys', 'echoes']) if (this[k]) for (const o of this[k]) this.scene.remove(o.mesh);
    this.grenades = []; this.walls = []; this.decoys = []; this.echoes = [];
  }

  start(heroId = 'riff', startGun = 'pistol') {
    this.resetRun(heroId, startGun);
    this.state = 'playing';
    this.audio.setIntensity(0);
    this.roomDelay = 1.0; this.pendingRoom = true;
    this.ui.banner('ROOM 1');
  }

  // ---------- camera / player ----------
  updateCamera() {
    const p = this.player;
    this.camera.position.set(p.x, p.y + EYE, p.z);
    this.camera.rotation.set(p.pitch, p.yaw, 0);
  }

  applyLook(dx, dy, sens, touch) {
    const base = touch ? 0.0042 : 0.0024;
    const p = this.player;
    p.yaw -= dx * base * sens;
    p.pitch -= dy * base * sens;
    const lim = Math.PI / 2 - 0.05;
    p.pitch = Math.max(-lim, Math.min(lim, p.pitch));
  }

  collides(x, z, r) {
    const h = this.r.arenaHalf;
    if (Math.abs(x) > h - r || Math.abs(z) > h - r) return true;
    for (const pl of this.r.pillars) if (Math.hypot(x - pl.x, z - pl.z) < pl.r + r) return true;
    return false;
  }

  moveEntity(e, dx, dz, r) {
    if (!this.collides(e.x + dx, e.z, r)) e.x += dx;
    if (!this.collides(e.x, e.z + dz, r)) e.z += dz;
  }

  get gun() { return GUNS[this.guns[this.gunIdx].id]; }
  treeLvl(tree, i) { return this.tree[tree][i]; }

  // ---------- rooms ----------
  startRoom() {
    this.pendingRoom = false;
    this.room++;
    this.player.x = 0; this.player.z = 12; this.player.yaw = 0; this.player.pitch = 0;
    if (this.room > ROOMS) { this.startBoss(); return; }
    this.waves = ROOM_WAVES[this.room - 1].map(w => w.slice());
    this.waveIdx = 0;
    this.roomActive = true;
    this.ui.banner('ROOM ' + this.room + ' / ' + ROOMS);
    this.nextWave();
    this.ui.hud?.(this);
  }

  nextWave() {
    if (this.waveIdx >= this.waves.length) return;
    this.toSpawn = this.waves[this.waveIdx++].slice();
    this.spawnTimer = 0.2;
  }

  startBoss() {
    this.roomActive = true;
    const mesh = buildBoss();
    mesh.group.position.set(0, 0, -10);
    this.scene.add(mesh.group);
    const hp = 5200;
    const b = { type: 'boss', mesh, x: 0, z: -10, hp, maxHp: hp, r: 2.4, alive: true, flash: 0, bob: 0, phase: 1, strafe: 1, attackStep: 0, openUntilBeat: -1, slow: 0, stun: 0, marked: 0, burn: 0 };
    this.enemies.push(b); this.boss = b;
    this.ui.banner('BOSS: THE METRONOME MECH');
    this.ui.boss?.(1, hp, hp);
    this.ui.hud?.(this);
  }

  spawnEnemy(type) {
    const h = this.r.arenaHalf - 1.5;
    let x, z, tries = 0;
    do {
      const side = Math.floor(Math.random() * 4);
      const a = (Math.random() * 2 - 1) * h;
      if (side === 0) { x = a; z = -h; } else if (side === 1) { x = a; z = h; } else if (side === 2) { x = -h; z = a; } else { x = h; z = a; }
      tries++;
    } while (Math.hypot(x - this.player.x, z - this.player.z) < 9 && tries < 10);
    const mesh = type === 'shooter' ? buildShooter() : type === 'tank' ? buildTank() : buildRusher();
    mesh.group.position.set(x, 0, z);
    this.scene.add(mesh.group);
    const hpScale = 1 + (this.room - 1) * 0.2;
    const baseHp = type === 'shooter' ? 55 : type === 'tank' ? 220 : 60;
    const e = {
      type, mesh, x, z, hp: baseHp * hpScale, maxHp: 0, r: type === 'shooter' ? 0.9 : type === 'tank' ? 1.1 : 0.5,
      speed: type === 'shooter' ? 2.2 : type === 'tank' ? 1.7 : 3.0 + Math.min(this.room * 0.15, 1.2),
      atkCd: 0, alive: true, flash: 0, bob: Math.random() * 6.28, strafe: Math.random() < 0.5 ? 1 : -1,
      slow: 0, stun: 0, marked: 0, vx: 0, vz: 0,
    };
    e.maxHp = e.hp;
    this.enemies.push(e);
  }

  roomCleared() {
    this.roomActive = false;
    if (this.room > ROOMS) return; // boss handled in damageEnemy
    this.runRes += 2;
    this.spawnDoors();
  }

  spawnDoors() {
    const pool = ['upgrade', 'gun', 'chips', 'heal'];
    if (this.room >= 3 && this.meta.unlocks.some(u => u === 'overcharge' || u === 'echochamber') && Math.random() < 0.35) pool.push('perk');
    const picks = [];
    // always offer an upgrade door
    picks.push('upgrade');
    while (picks.length < 3) { const c = pool[Math.floor(Math.random() * pool.length)]; if (!picks.includes(c)) picks.push(c); }
    picks.sort(() => Math.random() - 0.5);
    const xs = [-7, 0, 7];
    this.doors = picks.map((kind, i) => {
      const mesh = buildDoor(DOOR_INFO[kind].color);
      mesh.position.set(xs[i], 0, -18);
      this.scene.add(mesh);
      return { kind, mesh, x: xs[i], z: -18 };
    });
    this.state = 'doors';
    this.ui.doors?.(this.doors.map((d, i) => ({ i, kind: d.kind, ...DOOR_INFO[d.kind] })));
  }

  chooseDoor(i) {
    if (this.state !== 'doors' || !this.doors[i]) return;
    const d = this.doors[i];
    for (const dd of this.doors) this.scene.remove(dd.mesh);
    this.doors = [];
    this.ui.doors?.(null);
    if (d.kind === 'upgrade') { this.state = 'upgrade'; this.ui.upgrade?.(this.rollUpgrades()); return; }
    if (d.kind === 'gun') this.giveGun();
    if (d.kind === 'chips') { this.runChips += 15; this.ui.banner('+15 BEAT CHIPS'); }
    if (d.kind === 'heal') { this.heal(35); this.ui.banner('+35 HEALTH'); }
    if (d.kind === 'perk') this.givePerk();
    this.advanceRoom();
  }

  advanceRoom() {
    this.state = 'playing';
    this.pendingRoom = true; this.roomDelay = 0.8;
    for (const p of this.projectiles) this.scene.remove(p.mesh);
    this.projectiles = [];
    this.ui.hud?.(this);
  }

  giveGun() {
    const ids = Object.keys(GUNS).filter(id => id !== this.guns[0].id && (!this.guns[1] || id !== this.guns[1].id));
    const id = ids[Math.floor(Math.random() * ids.length)];
    const slot = this.guns[1] ? this.gunIdx : 1;
    this.guns[slot] = { id, perk: null };
    this.gunIdx = slot; this.streak = 0;
    this.ui.banner('GOT ' + GUNS[id].name);
  }

  givePerk() {
    const avail = [...this.meta.unlocks].filter(u => PERKS[u] && !this.perks.has(u));
    if (!avail.length) { this.runChips += 15; this.ui.banner('+15 BEAT CHIPS'); return; }
    const p = avail[Math.floor(Math.random() * avail.length)];
    this.perks.add(p);
    this.ui.banner('PERK: ' + PERKS[p].name.toUpperCase());
  }

  swapGun() {
    if (!this.guns[1]) return;
    this.gunIdx = 1 - this.gunIdx; this.streak = 0; this.fireCd = Math.max(this.fireCd, 0.15);
    this.ui.hud?.(this);
  }

  heal(n) { const p = this.player; p.hp = Math.min(p.maxHp, p.hp + n); this.ui.setHp(p.hp, p.maxHp, p.shield, p.maxShield); }

  // ---------- upgrades ----------
  rollUpgrades() {
    const opts = [];
    const trees = ['primary', 'secondary', 'passive'];
    const heroOpts = [];
    for (const t of trees) this.hero.trees[t].nodes.forEach((n, i) => { if (this.tree[t][i] < n.max) heroOpts.push({ kind: 'tree', tree: t, i, name: n.name, desc: n.desc, treeName: this.hero.trees[t].name, level: this.tree[t][i] + 1, max: n.max }); });
    heroOpts.sort(() => Math.random() - 0.5);
    // at least one hero-tree upgrade, rest mixed with stats
    if (heroOpts.length) opts.push(heroOpts.pop());
    const stats = STAT_UPGRADES.slice().sort(() => Math.random() - 0.5);
    while (opts.length < 3) {
      if (heroOpts.length && (Math.random() < 0.55 || !stats.length)) opts.push(heroOpts.pop());
      else if (stats.length) { const s = stats.pop(); opts.push({ ...s }); }
      else break;
    }
    return opts.sort(() => Math.random() - 0.5);
  }

  pickUpgrade(opt) {
    if (this.state !== 'upgrade' || !opt) return;
    if (opt.kind === 'tree') this.tree[opt.tree][opt.i]++;
    else {
      const m = this.mods;
      if (opt.id === 'dmg') m.dmg *= 1.15;
      if (opt.id === 'rate') m.rate *= 1.12;
      if (opt.id === 'hp') { this.player.maxHp += 20; this.heal(20); }
      if (opt.id === 'speed') m.speed *= 1.10;
      if (opt.id === 'dash') m.dash *= 0.8;
      if (opt.id === 'crit') m.crit *= 1.15;
    }
    this.upgradesTaken.push(opt.name);
    this.ui.upgrade?.(null);
    this.advanceRoom();
  }

  // ---------- beat helpers ----------
  isOnBeat() { return Math.abs(this.audio.getBeatInfo().deltaMs) <= BEAT_WINDOW_MS; }

  // ---------- shooting ----------
  fire() {
    if (this.state !== 'playing' || this.fireCd > 0) return;
    const gun = this.gun;
    let rate = this.mods.rate;
    if (this.heroId === 'riff') {
      const th = [10, 8, 6, 4][this.treeLvl('passive', 0)];
      if (this.combo >= th) rate *= 1.25;
    }
    this.fireCd = gun.interval / rate;
    const info = this.audio.getBeatInfo();
    let onBeat = Math.abs(info.deltaMs) <= BEAT_WINDOW_MS;
    if (this.buffs.amp > 0) onBeat = true;
    this.shots++;
    if (onBeat) { this.onBeatShots++; this.combo++; this.misses = 0; this.streak++; }
    else { this.misses++; this.streak = 0; if (this.misses >= (this.talent.combo >= 3 ? 3 : 2)) this.combo = 0; }
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.audio.setIntensity(this.combo);

    const X = Math.max(1, gun.streakX - (this.heroId === 'riff' ? this.treeLvl('passive', 2) : 0));
    const bonus = onBeat && this.streak > 0 && this.streak % X === 0;
    this.audio.sfxShot(onBeat, bonus);

    this.camera.updateMatrixWorld();
    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const hits = [];
    for (let k = 0; k < gun.pellets; k++) {
      const d = dir.clone();
      if (gun.spread) {
        const right = new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0)).normalize();
        const up = new THREE.Vector3().crossVectors(right, d).normalize();
        const a = Math.random() * Math.PI * 2, rr = Math.sqrt(Math.random()) * gun.spread;
        d.addScaledVector(right, Math.cos(a) * rr).addScaledVector(up, Math.sin(a) * rr).normalize();
      }
      const pierce = bonus && gun.id === 'rail';
      const hs = this.hitscan(origin, d, gun.range, pierce);
      if (!hs.length) this.addTracer(origin, origin.clone().add(d.clone().multiplyScalar(Math.min(gun.range, 40))), onBeat ? 0x3ff0ff : 0xa0a0ff);
      for (const h of hs) hits.push({ ...h, onBeat });
    }
    let hitInfo = null;
    const damaged = new Set();
    for (const h of hits) {
      const res = this.applyShotHit(h.enemy, h.weak, h.point, gun.dmg, onBeat, 1);
      hitInfo = { enemy: h.enemy.type, weak: h.weak, dmg: res };
      damaged.add(h.enemy);
    }
    if (bonus) this.gunBonus(gun, [...damaged], origin, dir, gun.dmg, onBeat);
    if (this.buffs.delay > 0 && hits.length) {
      const beatDur = info.beatDur || 0.4;
      this.echoes.push({ at: this.time + beatDur, hits: hits.map(h => ({ enemy: h.enemy, weak: h.weak, point: h.point.clone() })), dmg: gun.dmg, left: this.heroId === 'echo' && this.treeLvl('secondary', 2) ? 2 : 1, beatDur });
    }
    if (this.perks.has('overcharge') && onBeat && this.onBeatShots % 6 === 0) this.zapNearest(origin, gun.dmg * 1.5, null);
    this.shotsLog.push({ ctxTime: +this.audio.now().toFixed(4), deltaMs: +info.deltaMs.toFixed(1), onBeat, beatNum: info.beatNum, hit: hitInfo, combo: this.combo, bonus, streak: this.streak, bpm: info.bpm, gun: gun.id });
    if (this.shotsLog.length > 200) this.shotsLog.shift();
    this.ui.setCombo(this.combo, this.streak, X);
  }

  applyShotHit(enemy, weak, point, base, onBeat, scale) {
    if (!enemy.alive) return 0;
    let mult = 1;
    let critMult = 2 * this.mods.crit;
    if (this.heroId === 'riff') critMult *= 1 + 0.08 * this.treeLvl('passive', 1);
    if (onBeat) mult *= critMult;
    if (weak) mult *= 2 * this.mods.weak;
    if (this.buffs.beatDmg > 0) mult *= 1.25;
    if (enemy.marked > 0) mult *= 1 + 0.25 + 0.10 * (this.heroId === 'echo' ? this.treeLvl('passive', 0) : 0);
    if (enemy.type === 'boss') {
      // shoulder cores only take weak-spot damage while open; closed shoulders count as armour
      if (weak === 'closed') mult *= 0.25;
    }
    const dmg = Math.round(base * mult * this.mods.dmg * scale);
    this.damageEnemy(enemy, dmg, point, 'shot');
    const perfect = weak === true && onBeat;
    const label = perfect ? 'PERFECT ' + dmg : onBeat ? 'CRIT ' + dmg : weak === true ? 'WEAK SPOT ' + dmg : '' + dmg;
    this.ui.popup(point, label, perfect ? 'perfect' : onBeat ? 'crit' : weak === true ? 'weak' : 'normal');
    this.audio.sfxHit(perfect);
    if (this.heroId === 'echo' && weak === true && onBeat) enemy.marked = 6;
    if (this.heroId === 'echo' && enemy.marked > 0 && this.treeLvl('passive', 2)) this.heal(1);
    if (this.heroId === 'riff' && this.buffs.amp > 0 && onBeat && this.treeLvl('secondary', 1)) this.heal(2);
    return dmg;
  }

  gunBonus(gun, hitEnemies, origin, dir, base, onBeat) {
    const p0 = hitEnemies[0];
    if (gun.id === 'pistol') {
      if (!p0) { this.ui.popup(origin.clone().addScaledVector(dir, 6), 'RICOCHET', 'ric'); return; }
      let target = null, bd = 14;
      for (const e of this.enemies) { if (!e.alive || hitEnemies.includes(e)) continue; const d = Math.hypot(e.x - p0.x, e.z - p0.z); if (d < bd) { bd = d; target = e; } }
      const from = new THREE.Vector3(p0.x, 1.3, p0.z);
      this.ui.popup(from.clone().add(new THREE.Vector3(0, 0.6, 0)), 'RICOCHET!', 'ric');
      if (!target) return;
      const tp = new THREE.Vector3(target.x, this.centerY(target), target.z);
      this.addTracer(from, tp, 0xffb347, 0.25);
      this.damageEnemy(target, Math.round(base * 1.5 * this.mods.dmg), tp, 'bonus');
    } else if (gun.id === 'smg') {
      const c = p0 || null;
      const cx = c ? c.x : this.player.x, cz = c ? c.z : this.player.z;
      this.ringFx(cx, cz, 5, 0x3ff0ff);
      this.ui.popup(new THREE.Vector3(cx, 2, cz), 'SHOCK BURST!', 'ric');
      for (const e of this.enemies.slice()) if (e.alive && Math.hypot(e.x - cx, e.z - cz) < 5 + e.r) this.damageEnemy(e, Math.round(base * 2.5 * this.mods.dmg), new THREE.Vector3(e.x, this.centerY(e), e.z), 'bonus');
    } else if (gun.id === 'shotgun') {
      this.ui.popup(origin.clone().addScaledVector(dir, 5), 'BASS BLAST!', 'ric');
      for (const e of hitEnemies) {
        if (!e.alive || e.type === 'boss') continue;
        const dx = e.x - this.player.x, dz = e.z - this.player.z, d = Math.hypot(dx, dz) || 1;
        this.moveEntity(e, dx / d * 4, dz / d * 4, e.r);
        e.stun = Math.max(e.stun, 1.2);
      }
      for (const e of hitEnemies) if (e.alive) this.damageEnemy(e, Math.round(base * 2 * this.mods.dmg), new THREE.Vector3(e.x, this.centerY(e), e.z), 'bonus');
    } else if (gun.id === 'rail') {
      this.ui.popup(origin.clone().addScaledVector(dir, 6), 'PIERCING BEAM!', 'ric');
    }
  }

  zapNearest(origin, dmg, exclude) {
    let target = null, bd = 30;
    for (const e of this.enemies) { if (!e.alive || e === exclude) continue; const d = Math.hypot(e.x - this.player.x, e.z - this.player.z); if (d < bd) { bd = d; target = e; } }
    if (!target) return;
    const tp = new THREE.Vector3(target.x, this.centerY(target), target.z);
    this.addTracer(origin, tp, 0xfff36b, 0.2);
    this.damageEnemy(target, Math.round(dmg * this.mods.dmg), tp, 'bonus');
  }

  centerY(e) { return e.type === 'boss' ? 3.7 : e.type === 'shooter' ? 1.8 * 1.35 : e.type === 'tank' ? 1.6 : 1.15; }

  hitscan(origin, dir, range = 60, pierce = false) {
    this.raycaster.set(origin, dir);
    this.raycaster.far = range;
    const out = [];
    for (const e of this.enemies) {
      if (!e.alive) continue;
      let t = null, weak = false;
      if (e.type === 'boss') {
        const coreHits = this.raycaster.intersectObject(e.mesh.core, false);
        const open = this.bossOpen();
        let sh = null;
        for (const s of e.mesh.shoulders) { const h = this.raycaster.intersectObject(s.core, false); if (h.length && (!sh || h[0].distance < sh)) sh = h[0].distance; }
        const body = this.raySphere(origin, dir, new THREE.Vector3(e.x, 3.4, e.z), 2.6);
        if (coreHits.length) { t = coreHits[0].distance; weak = true; }
        else if (sh !== null) { t = sh; weak = open ? true : 'closed'; }
        else if (body !== null) t = body;
      } else {
        const coreHits = this.raycaster.intersectObject(e.mesh.core, false);
        const cy = e.type === 'shooter' ? 1.8 * 1.35 : e.type === 'tank' ? 1.5 : 1.15;
        const rad = e.type === 'shooter' ? 1.0 : e.type === 'tank' ? 1.35 : 0.72;
        const bodyT = this.raySphere(origin, dir, new THREE.Vector3(e.x, cy, e.z), rad);
        if (coreHits.length) { t = coreHits[0].distance; weak = true; }
        else if (bodyT !== null) t = bodyT;
      }
      if (t !== null) out.push({ enemy: e, weak, t, point: origin.clone().add(dir.clone().multiplyScalar(t)) });
    }
    out.sort((a, b) => a.t - b.t);
    return pierce ? out : out.slice(0, 1);
  }

  raySphere(origin, dir, c, r) {
    const oc = origin.clone().sub(c);
    const b = oc.dot(dir), cc = oc.dot(oc) - r * r;
    const disc = b * b - cc;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    return t > 0 ? t : (oc.length() < r ? 0.01 : null);
  }

  bossOpen() { return this.boss && this.boss.alive && (this.beatCount % 4 === 0 || this.boss.phase >= 3); }

  damageEnemy(e, dmg, point, src) {
    if (!e.alive) return;
    if (!Number.isFinite(dmg)) return;
    e.hp -= dmg; e.flash = 0.12;
    if (point) { const g = makeGlow(0xffffff, 1.2, 0.9); g.position.copy(point); this.scene.add(g); this.effects.push({ obj: g, life: 0.15, max: 0.15 }); }
    if (e.type === 'boss') {
      const frac = e.hp / e.maxHp;
      const ph = frac > 0.66 ? 1 : frac > 0.33 ? 2 : 3;
      if (ph !== e.phase) { e.phase = ph; this.ui.banner('PHASE ' + ph); if (ph === 2) { this.spawnEnemy('rusher'); this.spawnEnemy('rusher'); } if (ph === 3) { this.spawnEnemy('shooter'); this.spawnEnemy('rusher'); } }
      this.ui.boss?.(e.phase, Math.max(0, e.hp), e.maxHp);
    }
    if (e.hp <= 0) {
      e.alive = false; this.kills++;
      this.scene.remove(e.mesh.group);
      const burst = makeGlow(e.type === 'shooter' ? 0x3ff0ff : e.type === 'tank' ? 0xffb347 : 0xff3fd0, e.type === 'boss' ? 12 : 3.5, 1); burst.position.set(e.x, 1.2, e.z); this.scene.add(burst);
      this.effects.push({ obj: burst, life: 0.35, max: 0.35 });
      this.runChips += e.type === 'boss' ? 50 : e.type === 'tank' ? 4 : 2;
      if (e.marked > 0 && this.heroId === 'echo' && this.treeLvl('passive', 1)) {
        let best = null, bd = 14;
        for (const o of this.enemies) if (o.alive && o !== e) { const d = Math.hypot(o.x - e.x, o.z - e.z); if (d < bd) { bd = d; best = o; } }
        if (best) best.marked = 6;
      }
      if (this.perks.has('echochamber') && src === 'shot') {
        this.ringFx(e.x, e.z, 4.5, 0xff3fd0);
        for (const o of this.enemies.slice()) if (o.alive && o !== e && Math.hypot(o.x - e.x, o.z - e.z) < 4.5 + o.r) this.damageEnemy(o, 25, null, 'bonus');
      }
      if (e.type === 'boss') this.win();
    }
  }

  ringFx(x, z, radius, color) {
    const m = buildRingFx(color); m.position.x = x; m.position.z = z; this.scene.add(m);
    this.effects.push({ obj: m, life: 0.4, max: 0.4, grow: radius });
  }

  addTracer(a, b, color, life = 0.08) {
    const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
    this.scene.add(line);
    this.tracers.push({ line, life, max: life });
  }

  hurtPlayer(dmg, attacker) {
    const p = this.player;
    if (p.hurtCd > 0 || p.iframes > 0 || this.state !== 'playing') return;
    if (p.shield > 0) { const s = Math.min(p.shield, dmg); p.shield -= s; dmg -= s; }
    p.hp = Math.max(0, p.hp - dmg); p.hurtCd = 0.35;
    if (attacker && this.heroId === 'kick' && this.treeLvl('passive', 2) && attacker.alive) this.damageEnemy(attacker, 15, null, 'thorns');
    this.combo = 0; this.misses = 0; this.streak = 0;
    this.audio.setIntensity(0);
    this.audio.sfxHurt();
    this.ui.damage();
    this.ui.setCombo(this.combo, this.streak, this.gun.streakX);
    this.ui.setHp(p.hp, p.maxHp, p.shield, p.maxShield);
    if (p.hp <= 0) this.lose();
  }

  runStats() {
    return {
      room: Math.min(this.room, ROOMS + 1), roomsCleared: Math.max(0, Math.min(this.room, ROOMS + 1) - (this.state === 'won' ? 0 : 1)),
      bestCombo: this.bestCombo, acc: this.shots ? Math.round(100 * this.onBeatShots / this.shots) : 0,
      kills: this.kills, chips: this.runChips, resonance: this.runRes, time: Math.round(this.time), hero: this.heroId,
    };
  }

  lose() {
    if (this.state === 'over' || this.state === 'won') return;
    this.state = 'over';
    this.runRes += 3;
    this.ui.gameOver?.(this.runStats());
  }

  win() {
    if (this.state === 'won') return;
    this.state = 'won';
    this.runRes += 15; this.runChips += 25;
    for (const e of this.enemies) if (e.alive) { e.alive = false; this.scene.remove(e.mesh.group); }
    this.ui.win?.(this.runStats());
  }

  // ---------- abilities ----------
  useAbility(which) {
    if (this.state !== 'playing') return;
    const key = which === 'primary' ? 'p' : 's';
    if (this.abil[key] > 0) return;
    const def = which === 'primary' ? this.hero.primary : this.hero.secondary;
    let cd = def.cd * this.mods.cd;
    if (this.heroId === 'echo' && which === 'primary') cd *= 1 - 0.15 * this.treeLvl('primary', 0);
    this.abil[key] = cd;
    const p = this.player;
    const fwd = new THREE.Vector3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    const onBeat = this.isOnBeat();
    if (this.heroId === 'riff' && which === 'primary') {
      const mesh = buildGrenade(); this.scene.add(mesh);
      const start = new THREE.Vector3(p.x, p.y + 1.3, p.z);
      mesh.position.copy(start);
      this.camera.updateMatrixWorld();
      const dir = this.camera.getWorldDirection(new THREE.Vector3());
      this.grenades.push({ mesh, pos: start, born: this.time, cluster: this.treeLvl('primary', 1) > 0, vel: dir.multiplyScalar(16).add(new THREE.Vector3(0, 4, 0)), onBeat, fuse: 1.6 });
      this.audio.sfxDash();
    } else if (this.heroId === 'riff' && which === 'secondary') {
      this.buffs.amp = 6 + 2 * this.treeLvl('secondary', 0);
      if (this.treeLvl('secondary', 2)) { this.abil.p = Math.max(0, this.abil.p - 3); }
      this.ui.banner('AMP UP!');
    } else if (this.heroId === 'echo' && which === 'primary') {
      const mesh = buildDecoy(); mesh.position.set(p.x, 0, p.z); this.scene.add(mesh);
      this.decoys.push({ mesh, x: p.x, z: p.z, life: 3.5 });
      this.moveEntity(p, fwd.x * 7, fwd.z * 7, 0.45);
      p.iframes = Math.max(p.iframes, 0.3 + 0.5 * this.treeLvl('primary', 2) + (onBeat ? 0.3 : 0));
      this.audio.sfxDash();
    } else if (this.heroId === 'echo' && which === 'secondary') {
      this.buffs.delay = 6 + 2 * this.treeLvl('secondary', 0);
      this.ui.banner('DELAY!');
    } else if (this.heroId === 'kick' && which === 'primary') {
      const mesh = buildWall();
      const wx = p.x + fwd.x * 3, wz = p.z + fwd.z * 3;
      mesh.position.set(wx, 0, wz); mesh.rotation.y = p.yaw;
      const w = 1 + 0.25 * this.treeLvl('primary', 0); mesh.scale.x = w;
      this.scene.add(mesh);
      this.walls.push({ mesh, x: wx, z: wz, yaw: p.yaw, halfW: 2.5 * w, life: 6 + 2 * this.treeLvl('primary', 2), nx: fwd.x, nz: fwd.z });
      this.audio.sfxDash();
    } else if (this.heroId === 'kick' && which === 'secondary') {
      const R = 6 * (this.treeLvl('secondary', 2) ? 1.4 : 1);
      const dmg = 40 * (1 + 0.3 * this.treeLvl('secondary', 0)) * (onBeat ? 1.5 : 1) * this.mods.dmg;
      this.ringFx(p.x, p.z, R, 0xffb347);
      for (const e of this.enemies.slice()) {
        if (!e.alive) continue;
        const d = Math.hypot(e.x - p.x, e.z - p.z);
        if (d < R + e.r) {
          this.damageEnemy(e, Math.round(dmg), new THREE.Vector3(e.x, this.centerY(e), e.z), 'ability');
          if (e.alive && e.type !== 'boss') {
            const pull = Math.min(d - 1.5, 3); if (pull > 0) { e.x -= (e.x - p.x) / d * pull; e.z -= (e.z - p.z) / d * pull; }
            e.slow = 3; if (this.treeLvl('secondary', 1)) e.stun = Math.max(e.stun, 1.5);
          }
        }
      }
      this.audio.sfxHurt();
    }
    this.ui.hud?.(this);
  }

  detonate(gr) {
    const R = 4.5 * (1 + 0.3 * (this.heroId === 'riff' ? this.treeLvl('primary', 0) : 0));
    const dmg = 60 * (gr.onBeat ? 1.5 : 1) * this.mods.dmg * (1 + 0.15 * this.talent.bass);
    this.ringFx(gr.pos.x, gr.pos.z, R, 0xffb347);
    const burst = makeGlow(0xffb347, R * 1.5, 1); burst.position.copy(gr.pos); this.scene.add(burst); this.effects.push({ obj: burst, life: 0.35, max: 0.35 });
    for (const e of this.enemies.slice()) {
      if (!e.alive) continue;
      if (Math.hypot(e.x - gr.pos.x, e.z - gr.pos.z) < R + e.r) {
        this.damageEnemy(e, Math.round(dmg), new THREE.Vector3(e.x, this.centerY(e), e.z), 'ability');
        if (e.alive && this.heroId === 'riff' && this.treeLvl('primary', 2)) e.stun = Math.max(e.stun, 1.5);
      }
    }
    this.scene.remove(gr.mesh);
  }

  // ---------- main update ----------
  update(dt, cmd) {
    if (this.state !== 'playing' && this.state !== 'doors') return;
    this.time += dt;
    const p = this.player;
    this.fireCd = Math.max(0, this.fireCd - dt);
    p.hurtCd = Math.max(0, p.hurtCd - dt);
    p.dashCd = Math.max(0, p.dashCd - dt);
    p.iframes = Math.max(0, p.iframes - dt);
    this.abil.p = Math.max(0, this.abil.p - dt);
    this.abil.s = Math.max(0, this.abil.s - dt);
    for (const k of ['amp', 'delay', 'beatDmg']) this.buffs[k] = Math.max(0, this.buffs[k] - dt);

    if (cmd.look.dx || cmd.look.dy) this.applyLook(cmd.look.dx, cmd.look.dy, this.settings.aimSens, cmd.touch);

    const fwd = new THREE.Vector3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    const right = new THREE.Vector3(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
    const mv = new THREE.Vector3().addScaledVector(right, cmd.move.x).addScaledVector(fwd, -cmd.move.y);
    if (cmd.dash && p.dashCd <= 0) {
      p.dashT = 0.16; p.dashCd = 1.1 * this.mods.dash;
      p.dashDir.copy(mv.lengthSq() > 0.01 ? mv.clone().normalize() : fwd);
      this.audio.sfxDash();
      if (this.isOnBeat()) { p.iframes = Math.max(p.iframes, 0.45); this.ui.popup(new THREE.Vector3(p.x, p.y + 2.2, p.z), 'BEAT DASH', 'crit'); }
    }
    if (p.dashT > 0) { p.dashT -= dt; this.moveEntity(p, p.dashDir.x * 22 * dt, p.dashDir.z * 22 * dt, 0.45); }
    else this.moveEntity(p, mv.x * PLAYER_SPEED * this.mods.speed * dt, mv.z * PLAYER_SPEED * this.mods.speed * dt, 0.45);

    if (cmd.jump && p.y <= 0.001) {
      p.vy = 8.2;
      if (this.isOnBeat()) { this.buffs.beatDmg = 2.0; p.vy = 9.2; this.ui.popup(new THREE.Vector3(p.x, p.y + 2.2, p.z), 'BEAT JUMP +DMG', 'crit'); }
    }
    if (p.y > 0 || p.vy > 0) { p.vy -= GRAVITY * dt; p.y += p.vy * dt; if (p.y <= 0) { p.y = 0; p.vy = 0; } }
    if (cmd.swap) this.swapGun();
    if (cmd.primary) this.useAbility('primary');
    if (cmd.secondary) this.useAbility('secondary');

    if (this.state === 'playing') {
      if (this.settings.fireMode === 'tap') { if (cmd.firePressed) this.fire(); }
      else if (cmd.fireHeld || cmd.firePressed) this.fire();
    }

    const beatEvt = this.audio.pollBeatEvent();
    if (beatEvt >= 0) this.onBeat(beatEvt);

    if (this.state === 'doors') {
      for (const d of this.doors) {
        d.mesh.rotation.y += dt * 0.6;
        if (Math.hypot(p.x - d.x, p.z - d.z) < 1.8) { this.chooseDoor(this.doors.indexOf(d)); break; }
      }
      this.updateFx(dt);
      this.updateCamera();
      return;
    }

    // rooms
    if (this.pendingRoom) { this.roomDelay -= dt; if (this.roomDelay <= 0) this.startRoom(); }
    if (this.toSpawn.length) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) { this.spawnEnemy(this.toSpawn.shift()); this.spawnTimer = 0.6; }
    }

    this.updateEnemies(dt, beatEvt);
    this.updateProjectiles(dt);
    this.updateAbilities(dt, beatEvt);
    this.updateEchoes();
    this.updateFx(dt);
    this.enemies = this.enemies.filter(e => e.alive);

    if (this.roomActive && !this.pendingRoom) {
      const alive = this.enemies.filter(e => e.alive).length;
      if (!this.toSpawn.length && alive === 0) {
        if (this.waveIdx < this.waves.length) this.nextWave();
        else if (this.room <= ROOMS) this.roomCleared();
      }
    }
    this.updateCamera();
    this.hudTimer = (this.hudTimer || 0) - dt;
    if (this.hudTimer <= 0) { this.hudTimer = 0.1; this.ui.hud?.(this); }
  }

  onBeat(b) {
    this.beatCount = b;
    const p = this.player;
    if (this.heroId === 'kick' && b % 4 === 0 && p.maxShield > 0) {
      const cap = p.maxShield + (this.treeLvl('passive', 1) ? 25 : 0);
      p.shield = Math.min(cap, p.shield + 6 + 3 * this.treeLvl('passive', 0));
      this.ui.setHp(p.hp, p.maxHp, p.shield, p.maxShield);
    }
    // grenades detonate on the next beat
    for (const gr of this.grenades) if (!gr.done && this.time - gr.born >= 0.12) { gr.done = true; }
    const exploding = this.grenades.filter(gr => gr.done);
    for (const gr of exploding) {
      this.detonate(gr);
      if (gr.cluster) for (let i = 0; i < 2; i++) {
        const a = Math.random() * 6.28;
        this.ringFx(gr.pos.x + Math.cos(a) * 3, gr.pos.z + Math.sin(a) * 3, 3, 0xffb347);
        for (const e of this.enemies.slice()) if (e.alive && Math.hypot(e.x - gr.pos.x - Math.cos(a) * 3, e.z - gr.pos.z - Math.sin(a) * 3) < 3 + e.r) this.damageEnemy(e, Math.round(30 * this.mods.dmg), null, 'ability');
      }
    }
    this.grenades = this.grenades.filter(gr => !gr.done);
    // pulse wall pulses damage on the beat
    for (const w of this.walls) {
      for (const e of this.enemies.slice()) if (e.alive && Math.hypot(e.x - w.x, e.z - w.z) < 3.2) this.damageEnemy(e, Math.round(12 * this.mods.dmg), null, 'ability');
    }
    // boss attacks on the beat
    if (this.boss && this.boss.alive && this.state === 'playing') this.bossBeat(b);
    // shoulder glow shows open state
    if (this.boss && this.boss.alive) {
      const open = this.bossOpen();
      for (const s of this.boss.mesh.shoulders) { s.core.material.color.set(open ? 0xff9a2a : 0x553311); s.glow.material.opacity = open ? 0.9 : 0.15; }
    }
  }

  bossBeat(b) {
    const boss = this.boss, p = this.player;
    const ph = boss.phase;
    boss.attackStep++;
    const from = new THREE.Vector3(boss.x, 4.2, boss.z + 1.2);
    const shoot = (spread, speed) => {
      const mesh = buildProjectile(); mesh.scale.setScalar(1.4); mesh.position.copy(from); this.scene.add(mesh);
      const target = new THREE.Vector3(p.x, p.y + 1.2, p.z);
      const dir = target.sub(from).normalize();
      if (spread) { dir.x += spread; dir.normalize(); }
      this.projectiles.push({ mesh, pos: from.clone(), dir, speed, life: 7, dmg: 9 });
    };
    if (ph === 1) { if (b % 2 === 0) shoot(0, 8); }
    else if (ph === 2) { shoot(0, 9); if (b % 4 === 0) { shoot(0.18, 8); shoot(-0.18, 8); } }
    else { shoot(0, 10); shoot(0.14, 9); shoot(-0.14, 9); }
    // slam ring every 4 beats in phase 2+, 2 beats in phase 3
    const slamEvery = ph === 3 ? 2 : 4;
    if (ph >= 2 && b % slamEvery === 0) {
      this.ringFx(boss.x, boss.z, 9, 0xff3f6f);
      if (Math.hypot(p.x - boss.x, p.z - boss.z) < 9 && p.y < 0.6) this.hurtPlayer(12, boss);
    }
  }

  updateAbilities(dt, beatEvt) {
    // grenades physics
    for (const gr of this.grenades) {
      gr.vel.y -= GRAVITY * dt;
      gr.pos.addScaledVector(gr.vel, dt);
      if (gr.pos.y < 0.25) { gr.pos.y = 0.25; gr.vel.set(0, 0, 0); }
      gr.mesh.position.copy(gr.pos);
      gr.fuse -= dt;
    }
    for (const gr of this.grenades) if (gr.fuse <= 0 && !gr.done) { gr.done = true; this.detonate(gr); }
    this.grenades = this.grenades.filter(gr => !gr.done || (this.scene.remove(gr.mesh), false));
    for (const w of this.walls) { w.life -= dt; w.mesh.children[0].material.opacity = 0.25 + 0.25 * this.beatPulse; }
    this.walls = this.walls.filter(w => { if (w.life <= 0) { this.scene.remove(w.mesh); return false; } return true; });
    for (const d of this.decoys) { d.life -= dt; d.mesh.rotation.y += dt * 2; }
    for (const d of this.decoys) if (d.life <= 0) {
      this.scene.remove(d.mesh);
      if (this.heroId === 'echo' && this.treeLvl('primary', 1)) {
        this.ringFx(d.x, d.z, 4, 0x3ff0ff);
        for (const e of this.enemies.slice()) if (e.alive && Math.hypot(e.x - d.x, e.z - d.z) < 4 + e.r) this.damageEnemy(e, Math.round(45 * this.mods.dmg), null, 'ability');
      }
    }
    this.decoys = this.decoys.filter(d => d.life > 0);
  }

  updateEchoes() {
    for (const ec of this.echoes) {
      if (this.time >= ec.at) {
        for (const h of ec.hits) if (h.enemy.alive) {
          const canCrit = this.heroId === 'echo' && this.treeLvl('secondary', 1) && this.isOnBeat();
          const dmg = Math.round(ec.dmg * 0.6 * this.mods.dmg * (canCrit ? 2 : 1));
          this.damageEnemy(h.enemy, dmg, h.point, 'echo');
          this.ui.popup(h.point, 'ECHO ' + dmg, 'crit');
        }
        ec.left--; ec.at += ec.beatDur;
      }
    }
    this.echoes = this.echoes.filter(ec => ec.left > 0);
  }

  updateFx(dt) {
    for (const t of this.tracers) { t.life -= dt; t.line.material.opacity = Math.max(0, t.life / t.max); }
    this.tracers = this.tracers.filter(t => { if (t.life <= 0) { this.scene.remove(t.line); t.line.geometry.dispose(); return false; } return true; });
    for (const f of this.effects) {
      f.life -= dt; const k = Math.max(0, f.life / f.max); f.obj.material.opacity = k * 0.9;
      if (f.grow) { const s = 1 + (1 - k) * f.grow; f.obj.scale.set(s, s, s); } else f.obj.scale.multiplyScalar(1 + dt * 3);
    }
    this.effects = this.effects.filter(f => { if (f.life <= 0) { this.scene.remove(f.obj); return false; } return true; });
  }

  targetFor(e) {
    // decoys pull aggro
    let best = null, bd = 12;
    for (const d of this.decoys) { const dist = Math.hypot(d.x - e.x, d.z - e.z); if (dist < bd) { bd = dist; best = d; } }
    return best ? { x: best.x, z: best.z, y: 0, decoy: true } : { x: this.player.x, z: this.player.z, y: this.player.y, decoy: false };
  }

  updateEnemies(dt, beatEvt) {
    const p = this.player;
    const pulse = this.beatPulse || 0;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.stun = Math.max(0, (e.stun || 0) - dt);
      e.slow = Math.max(0, (e.slow || 0) - dt);
      e.marked = Math.max(0, (e.marked || 0) - dt);
      const tg = this.targetFor(e);
      const dx = tg.x - e.x, dz = tg.z - e.z, dist = Math.hypot(dx, dz) || 0.001;
      const nx = dx / dist, nz = dz / dist;
      const sp = e.speed * (e.slow > 0 ? 0.5 : 1) * (e.stun > 0 ? 0 : 1);
      if (e.type === 'rusher' || e.type === 'tank') {
        const reach = e.type === 'tank' ? 2.2 : 1.25;
        if (dist > reach) this.moveEntity(e, nx * sp * dt, nz * sp * dt, e.r);
        e.atkCd -= dt;
        const pd = Math.hypot(p.x - e.x, p.z - e.z);
        if (e.stun <= 0 && pd <= reach + 0.4 && e.atkCd <= 0 && p.y < 1.2) { e.atkCd = e.type === 'tank' ? 1.6 : 1.0; this.hurtPlayer(e.type === 'tank' ? 18 : 10, e); }
      } else if (e.type === 'shooter') {
        let mx = 0, mz = 0;
        if (dist > 13) { mx += nx; mz += nz; } else if (dist < 8) { mx -= nx; mz -= nz; }
        mx += -nz * 0.6 * e.strafe; mz += nx * 0.6 * e.strafe;
        this.moveEntity(e, mx * sp * dt, mz * sp * dt, e.r);
        if (beatEvt >= 0 && beatEvt % 2 === 0 && dist < 30 && e.stun <= 0) this.fireProjectile(e, tg);
      } else if (e.type === 'boss') {
        // slow strafe side to side
        e.x += e.strafe * 1.2 * dt;
        if (e.x > 9) e.strafe = -1; if (e.x < -9) e.strafe = 1;
      }
      for (const o of this.enemies) if (o !== e && o.alive && o.type !== 'boss' && e.type !== 'boss') {
        const d = Math.hypot(e.x - o.x, e.z - o.z);
        if (d < 1.1 && d > 0.001) { e.x += (e.x - o.x) / d * dt * 1.5; e.z += (e.z - o.z) / d * dt * 1.5; }
      }
      const g = e.mesh.group;
      e.bob += dt * 2;
      g.position.set(e.x, e.type === 'shooter' ? Math.sin(e.bob) * 0.15 : 0, e.z);
      const fdx = p.x - e.x, fdz = p.z - e.z;
      if (e.type !== 'boss') g.rotation.y = Math.atan2(fdx, fdz); else g.rotation.y = Math.atan2(fdx, fdz) * 0.3;
      e.flash = Math.max(0, e.flash - dt);
      const s = 0.35 + 0.65 * pulse;
      const hue = e.type === 'shooter' ? 0.52 : e.type === 'tank' ? 0.09 : e.type === 'boss' ? 0.8 : 0.88;
      e.mesh.edgeMat.color.setHSL(hue, 1, 0.35 + 0.3 * s);
      e.mesh.coreGlow.material.opacity = 0.55 + 0.45 * pulse;
      if (e.mesh.marker) e.mesh.marker.rotation.y += dt * 3;
      const base = e.type === 'shooter' ? 0x10203a : e.type === 'tank' ? 0x2a1230 : e.type === 'boss' ? 0x1a0f33 : 0x22143f;
      if (e.flash > 0) e.mesh.bodyMat.color.set(0xffffff); else if (e.marked > 0) e.mesh.bodyMat.color.set(0x1d4f66); else e.mesh.bodyMat.color.set(base);
    }
  }

  fireProjectile(e, tg) {
    const mesh = buildProjectile();
    const start = new THREE.Vector3(e.x, 2.4, e.z);
    mesh.position.copy(start); this.scene.add(mesh);
    const target = new THREE.Vector3(tg.x, (tg.y || 0) + 1.2, tg.z);
    const dir = target.sub(start).normalize();
    this.projectiles.push({ mesh, pos: start, dir, speed: 7.5, life: 6, dmg: 8, decoy: tg.decoy });
  }

  updateProjectiles(dt) {
    const p = this.player;
    for (const pr of this.projectiles) {
      const prev = pr.pos.clone();
      pr.pos.addScaledVector(pr.dir, pr.speed * dt); pr.life -= dt;
      pr.mesh.position.copy(pr.pos);
      // pulse walls block enemy shots
      for (const w of this.walls) {
        const side0 = (prev.x - w.x) * w.nx + (prev.z - w.z) * w.nz;
        const side1 = (pr.pos.x - w.x) * w.nx + (pr.pos.z - w.z) * w.nz;
        const lateral = Math.abs(-(pr.pos.x - w.x) * w.nz + (pr.pos.z - w.z) * w.nx);
        if (side0 > 0 && side1 <= 0 && lateral < w.halfW && pr.pos.y < 3) {
          pr.life = 0;
          if (this.treeLvl('primary', 1)) { let best = null, bd = 30; for (const e of this.enemies) if (e.alive) { const d = Math.hypot(e.x - w.x, e.z - w.z); if (d < bd) { bd = d; best = e; } } if (best) this.damageEnemy(best, 20, null, 'ability'); }
        }
      }
      if (pr.life <= 0) continue;
      const pc = new THREE.Vector3(p.x, p.y + 1.1, p.z);
      if (pr.pos.distanceTo(pc) < 0.75) { pr.life = 0; this.hurtPlayer(pr.dmg || 8); }
      for (const d of this.decoys) if (Math.hypot(pr.pos.x - d.x, pr.pos.z - d.z) < 0.8) pr.life = 0;
      if (this.collides(pr.pos.x, pr.pos.z, 0.1) || pr.pos.y < 0) pr.life = 0;
    }
    this.projectiles = this.projectiles.filter(pr => { if (pr.life <= 0) { this.scene.remove(pr.mesh); return false; } return true; });
  }

  debug() {
    return {
      state: this.state, room: this.room, wave: this.room, hp: +this.player.hp.toFixed(1), shield: +this.player.shield.toFixed(1), combo: this.combo, bestCombo: this.bestCombo, streak: this.streak,
      hero: this.heroId, guns: this.guns.map(g => g && g.id), gunIdx: this.gunIdx, chips: this.runChips, resonance: this.runRes,
      doors: this.doors.map(d => d.kind), abilities: { p: +this.abil.p.toFixed(1), s: +this.abil.s.toFixed(1) },
      boss: this.boss ? { hp: +this.boss.hp.toFixed(0), phase: this.boss.phase, alive: this.boss.alive } : null,
      player: { x: +this.player.x.toFixed(3), z: +this.player.z.toFixed(3), y: +this.player.y.toFixed(3), yaw: +this.player.yaw.toFixed(4), pitch: +this.player.pitch.toFixed(4) },
      enemies: this.enemies.filter(e => e.alive).map(e => ({ type: e.type, x: +e.x.toFixed(2), z: +e.z.toFixed(2), hp: +e.hp.toFixed(1) })),
      projectiles: this.projectiles.length, shots: this.shotsLog.slice(-20),
    };
  }
}
