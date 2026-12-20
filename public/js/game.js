// Game state + simulation (no DOM/audio device specifics: talks to audio clock, input commands, renderer scene).
import * as THREE from 'three';
import { buildRusher, buildDrone, buildProjectile, makeGlow } from './render.js';
import { BEAT_WINDOW_MS } from './audio.js';

const PISTOL_DMG = 20;
const PISTOL_INTERVAL = 0.19; // seconds between shots while held
const PLAYER_SPEED = 6.2;
const GRAVITY = 22;
const EYE = 1.65;

export class Game {
  constructor(renderer, audio, settings, ui) {
    this.r = renderer; this.audio = audio; this.settings = settings; this.ui = ui;
    this.scene = renderer.scene; this.camera = renderer.camera;
    this.state = 'menu'; // menu | playing | paused | over
    this.enemies = []; this.projectiles = []; this.tracers = []; this.effects = [];
    this.raycaster = new THREE.Raycaster();
    this.tmpV = new THREE.Vector3();
    this.shotsLog = [];
    this.resetRun();
  }

  resetRun() {
    for (const e of this.enemies) this.scene.remove(e.mesh.group);
    for (const p of this.projectiles) this.scene.remove(p.mesh);
    for (const t of this.tracers) this.scene.remove(t.line);
    for (const f of this.effects) this.scene.remove(f.obj);
    this.enemies = []; this.projectiles = []; this.tracers = []; this.effects = [];
    this.player = { x: 0, z: 12, y: 0, vy: 0, yaw: 0, pitch: 0, hp: 100, maxHp: 100, dashT: 0, dashCd: 0, dashDir: new THREE.Vector3(), hurtCd: 0 };
    this.wave = 0; this.waveDelay = 0.8; this.toSpawn = []; this.spawnTimer = 0;
    this.combo = 0; this.bestCombo = 0; this.misses = 0; this.streak = 0;
    this.shots = 0; this.onBeatShots = 0;
    this.fireCd = 0; this.kills = 0;
    this.time = 0;
    this.updateCamera();
  }

  start() {
    this.resetRun();
    this.state = 'playing';
    this.audio.setIntensity(0);
    this.ui.banner('WAVE 1');
    this.waveDelay = 1.2;
    this.nextWavePending = true;
  }

  // ---- camera / player ----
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

  // ---- waves ----
  startWave() {
    this.wave++;
    this.nextWavePending = false;
    const n = Math.min(3 + this.wave, 12);
    const drones = this.wave >= 2 ? Math.min(Math.floor(this.wave / 2) + 1, Math.floor(n / 2)) : 0;
    this.toSpawn = [];
    for (let i = 0; i < n; i++) this.toSpawn.push(i < drones ? 'drone' : 'rusher');
    this.spawnTimer = 0;
    this.ui.banner('WAVE ' + this.wave);
    this.ui.setWave(this.wave);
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
    const mesh = type === 'drone' ? buildDrone() : buildRusher();
    mesh.group.position.set(x, 0, z);
    this.scene.add(mesh.group);
    const hpScale = 1 + (this.wave - 1) * 0.12;
    const e = {
      type, mesh, x, z, hp: (type === 'drone' ? 40 : 50) * hpScale, maxHp: 0, r: type === 'drone' ? 0.7 : 0.5,
      speed: (type === 'drone' ? 2.2 : 3.0 + Math.min(this.wave * 0.15, 1.8)),
      atkCd: 0, alive: true, flash: 0, bob: Math.random() * 6.28, strafe: Math.random() < 0.5 ? 1 : -1,
    };
    e.maxHp = e.hp;
    // hit volumes: body sphere + core
    this.enemies.push(e);
  }

  // ---- shooting ----
  fire() {
    if (this.state !== 'playing' || this.fireCd > 0) return;
    this.fireCd = PISTOL_INTERVAL;
    const info = this.audio.getBeatInfo();
    const onBeat = Math.abs(info.deltaMs) <= BEAT_WINDOW_MS;
    this.shots++;
    if (onBeat) { this.onBeatShots++; this.combo++; this.misses = 0; this.streak++; }
    else { this.misses++; this.streak = 0; if (this.misses >= 2) this.combo = 0; }
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.audio.setIntensity(this.combo);

    const ricochet = onBeat && this.streak > 0 && this.streak % 4 === 0;
    this.audio.sfxShot(onBeat, ricochet);

    this.camera.updateMatrixWorld();
    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const hit = this.hitscan(origin, dir);
    let hitInfo = null;
    if (hit) {
      const { enemy, weak, point } = hit;
      let mult = 1;
      if (onBeat) mult *= 2;
      if (weak) mult *= 2;
      const dmg = PISTOL_DMG * mult;
      this.damageEnemy(enemy, dmg, point);
      const label = weak && onBeat ? 'PERFECT ' + dmg : onBeat ? 'CRIT ' + dmg : weak ? 'WEAK SPOT ' + dmg : '' + dmg;
      this.ui.popup(point, label, weak && onBeat ? 'perfect' : onBeat ? 'crit' : weak ? 'weak' : 'normal');
      this.audio.sfxHit(weak && onBeat);
      hitInfo = { enemy: enemy.type, weak, dmg };
      if (ricochet) this.doRicochet(enemy, point, onBeat);
    } else {
      const end = origin.clone().add(dir.clone().multiplyScalar(40));
      this.addTracer(origin, end, onBeat ? 0x3ff0ff : 0xa0a0ff);
      if (onBeat) this.ui.popup(origin.clone().add(dir.clone().multiplyScalar(6)), 'ON BEAT', 'crit');
    }
    if (ricochet && !hit) this.ui.popup(origin.clone().add(dir.clone().multiplyScalar(6)), 'RICOCHET', 'ric');
    this.shotsLog.push({ ctxTime: +this.audio.now().toFixed(4), deltaMs: +info.deltaMs.toFixed(1), onBeat, beatNum: info.beatNum, hit: hitInfo, combo: this.combo, ricochet, streak: this.streak, bpm: info.bpm });
    if (this.shotsLog.length > 200) this.shotsLog.shift();
    this.ui.setCombo(this.combo, this.streak);
  }

  hitscan(origin, dir) {
    this.raycaster.set(origin, dir);
    this.raycaster.far = 60;
    let best = null;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      // core first
      const coreHits = this.raycaster.intersectObject(e.mesh.core, false);
      const bodyCenter = new THREE.Vector3(e.x, e.type === 'drone' ? 1.8 : 1.15, e.z);
      // body: ray-sphere test
      const oc = origin.clone().sub(bodyCenter);
      const b = oc.dot(dir), c = oc.dot(oc) - (e.type === 'drone' ? 0.75 : 0.72) ** 2;
      const disc = b * b - c;
      let bodyT = null;
      if (disc >= 0) { const t = -b - Math.sqrt(disc); if (t > 0) bodyT = t; }
      let t = null, weak = false;
      if (coreHits.length) { t = coreHits[0].distance; weak = true; }
      else if (bodyT !== null) { t = bodyT; }
      if (t !== null && (!best || t < best.t)) best = { enemy: e, weak, t, point: origin.clone().add(dir.clone().multiplyScalar(t)) };
    }
    // walls limit range
    return best;
  }

  doRicochet(from, point, onBeat) {
    let target = null, bd = 14;
    for (const e of this.enemies) {
      if (!e.alive || e === from) continue;
      const d = Math.hypot(e.x - from.x, e.z - from.z);
      if (d < bd) { bd = d; target = e; }
    }
    this.ui.popup(point.clone().add(new THREE.Vector3(0, 0.5, 0)), 'RICOCHET!', 'ric');
    if (!target) return;
    const tp = new THREE.Vector3(target.x, target.type === 'drone' ? 1.8 : 1.2, target.z);
    this.addTracer(point, tp, 0xffb347, 0.25);
    const dmg = PISTOL_DMG * 1.5;
    this.damageEnemy(target, dmg, tp);
    this.ui.popup(tp, '' + dmg, 'ric');
  }

  damageEnemy(e, dmg, point) {
    if (!e.alive) return;
    e.hp -= dmg; e.flash = 0.12;
    const g = makeGlow(0xffffff, 1.2, 0.9); g.position.copy(point); this.scene.add(g);
    this.effects.push({ obj: g, life: 0.15, max: 0.15 });
    if (e.hp <= 0) {
      e.alive = false; this.kills++;
      this.scene.remove(e.mesh.group);
      const burst = makeGlow(e.type === 'drone' ? 0x3ff0ff : 0xff3fd0, 3.5, 1); burst.position.set(e.x, 1.2, e.z); this.scene.add(burst);
      this.effects.push({ obj: burst, life: 0.35, max: 0.35 });
    }
  }

  addTracer(a, b, color, life = 0.08) {
    // start tracer from lower right (gun) for feel
    const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
    this.scene.add(line);
    this.tracers.push({ line, life, max: life });
  }

  hurtPlayer(dmg) {
    const p = this.player;
    if (p.hurtCd > 0 || this.state !== 'playing') return;
    p.hp = Math.max(0, p.hp - dmg); p.hurtCd = 0.35;
    this.combo = 0; this.misses = 0; this.streak = 0;
    this.audio.setIntensity(0);
    this.audio.sfxHurt();
    this.ui.damage();
    this.ui.setCombo(this.combo, this.streak);
    this.ui.setHp(p.hp, p.maxHp);
    if (p.hp <= 0) { this.state = 'over'; this.ui.gameOver(this.wave, this.bestCombo, this.shots ? Math.round(100 * this.onBeatShots / this.shots) : 0); }
  }

  // ---- main update ----
  update(dt, cmd) {
    if (this.state !== 'playing') return;
    this.time += dt;
    const p = this.player;
    this.fireCd = Math.max(0, this.fireCd - dt);
    p.hurtCd = Math.max(0, p.hurtCd - dt);
    p.dashCd = Math.max(0, p.dashCd - dt);

    if (cmd.look.dx || cmd.look.dy) this.applyLook(cmd.look.dx, cmd.look.dy, this.settings.aimSens, cmd.touch);

    // movement
    const fwd = new THREE.Vector3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
    const right = new THREE.Vector3(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
    const mv = new THREE.Vector3().addScaledVector(right, cmd.move.x).addScaledVector(fwd, -cmd.move.y);
    if (cmd.dash && p.dashCd <= 0) {
      p.dashT = 0.16; p.dashCd = 1.1;
      p.dashDir.copy(mv.lengthSq() > 0.01 ? mv.clone().normalize() : fwd);
      this.audio.sfxDash();
    }
    if (p.dashT > 0) { p.dashT -= dt; this.moveEntity(p, p.dashDir.x * 22 * dt, p.dashDir.z * 22 * dt, 0.45); }
    else this.moveEntity(p, mv.x * PLAYER_SPEED * dt, mv.z * PLAYER_SPEED * dt, 0.45);

    if (cmd.jump && p.y <= 0.001) p.vy = 8.2;
    if (p.y > 0 || p.vy > 0) { p.vy -= GRAVITY * dt; p.y += p.vy * dt; if (p.y <= 0) { p.y = 0; p.vy = 0; } }

    // fire
    if (this.settings.fireMode === 'tap') { if (cmd.firePressed) this.fire(); }
    else if (cmd.fireHeld || cmd.firePressed) this.fire();

    // waves
    if (this.nextWavePending) { this.waveDelay -= dt; if (this.waveDelay <= 0) this.startWave(); }
    if (this.toSpawn.length) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) { this.spawnEnemy(this.toSpawn.shift()); this.spawnTimer = 0.45; }
    }

    const beatEvt = this.audio.pollBeatEvent();
    this.updateEnemies(dt, beatEvt);
    this.updateProjectiles(dt);

    // fx
    for (const t of this.tracers) { t.life -= dt; t.line.material.opacity = Math.max(0, t.life / t.max); }
    this.tracers = this.tracers.filter(t => { if (t.life <= 0) { this.scene.remove(t.line); t.line.geometry.dispose(); return false; } return true; });
    for (const f of this.effects) { f.life -= dt; const k = Math.max(0, f.life / f.max); f.obj.material.opacity = k; f.obj.scale.multiplyScalar(1 + dt * 3); }
    this.effects = this.effects.filter(f => { if (f.life <= 0) { this.scene.remove(f.obj); return false; } return true; });
    this.enemies = this.enemies.filter(e => e.alive);

    if (!this.nextWavePending && !this.toSpawn.length && !this.enemies.length) { this.nextWavePending = true; this.waveDelay = 2.0; }

    this.updateCamera();
  }

  updateEnemies(dt, beatEvt) {
    const p = this.player;
    const pulse = this.beatPulse;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      const dx = p.x - e.x, dz = p.z - e.z, dist = Math.hypot(dx, dz) || 0.001;
      const nx = dx / dist, nz = dz / dist;
      if (e.type === 'rusher') {
        if (dist > 1.25) this.moveEntity(e, nx * e.speed * dt, nz * e.speed * dt, e.r);
        e.atkCd -= dt;
        if (dist <= 1.6 && e.atkCd <= 0 && p.y < 1.2) { e.atkCd = 1.0; this.hurtPlayer(10); }
      } else {
        // keep distance ~ 9-13, strafe
        let mx = 0, mz = 0;
        if (dist > 13) { mx += nx; mz += nz; } else if (dist < 8) { mx -= nx; mz -= nz; }
        mx += -nz * 0.6 * e.strafe; mz += nx * 0.6 * e.strafe;
        this.moveEntity(e, mx * e.speed * dt, mz * e.speed * dt, e.r);
        if (beatEvt >= 0 && beatEvt % 2 === 0 && dist < 30) this.fireProjectile(e);
      }
      // separation from other enemies
      for (const o of this.enemies) if (o !== e && o.alive) {
        const d = Math.hypot(e.x - o.x, e.z - o.z);
        if (d < 1.1 && d > 0.001) { e.x += (e.x - o.x) / d * dt * 1.5; e.z += (e.z - o.z) / d * dt * 1.5; }
      }
      const g = e.mesh.group;
      e.bob += dt * 2;
      g.position.set(e.x, e.type === 'drone' ? Math.sin(e.bob) * 0.15 : 0, e.z);
      g.rotation.y = Math.atan2(dx, dz);
      // strobe on the beat
      e.flash = Math.max(0, e.flash - dt);
      const s = 0.35 + 0.65 * pulse;
      e.mesh.edgeMat.color.setHSL(e.type === 'drone' ? 0.52 : 0.88, 1, 0.35 + 0.3 * s);
      e.mesh.coreGlow.material.opacity = 0.55 + 0.45 * pulse;
      if (e.flash > 0) e.mesh.bodyMat.color.set(0xffffff); else e.mesh.bodyMat.color.set(e.type === 'drone' ? 0x10203a : 0x22143f);
    }
  }

  fireProjectile(e) {
    const p = this.player;
    const mesh = buildProjectile();
    const start = new THREE.Vector3(e.x, 1.8, e.z);
    mesh.position.copy(start); this.scene.add(mesh);
    const target = new THREE.Vector3(p.x, p.y + 1.2, p.z);
    const dir = target.sub(start).normalize();
    this.projectiles.push({ mesh, pos: start, dir, speed: 7.5, life: 6 });
  }

  updateProjectiles(dt) {
    const p = this.player;
    for (const pr of this.projectiles) {
      pr.pos.addScaledVector(pr.dir, pr.speed * dt); pr.life -= dt;
      pr.mesh.position.copy(pr.pos);
      const pc = new THREE.Vector3(p.x, p.y + 1.1, p.z);
      if (pr.pos.distanceTo(pc) < 0.75) { pr.life = 0; this.hurtPlayer(8); }
      if (this.collides(pr.pos.x, pr.pos.z, 0.1) || pr.pos.y < 0) pr.life = 0;
    }
    this.projectiles = this.projectiles.filter(pr => { if (pr.life <= 0) { this.scene.remove(pr.mesh); return false; } return true; });
  }

  debug() {
    return {
      state: this.state, wave: this.wave, hp: this.player.hp, combo: this.combo, bestCombo: this.bestCombo, streak: this.streak,
      player: { x: +this.player.x.toFixed(3), z: +this.player.z.toFixed(3), y: +this.player.y.toFixed(3), yaw: +this.player.yaw.toFixed(4), pitch: +this.player.pitch.toFixed(4) },
      enemies: this.enemies.map(e => ({ type: e.type, x: +e.x.toFixed(2), z: +e.z.toFixed(2), hp: +e.hp.toFixed(1) })),
      projectiles: this.projectiles.length, shots: this.shotsLog.slice(-20),
    };
  }
}
