// Beatshot audio: original bouncy electro-house/chiptune track generated with WebAudio,
// plus the master beat clock. Tempo can change (145/152/158/165 BPM) but ONLY on bar
// boundaries inside the lookahead scheduler. Every beat time is recorded in a tempo map,
// and all gameplay beat timing reads that map via AudioContext.currentTime.
export const BPM = 145; // base tempo (also used for calibration)
export const BEAT_SEC = 60 / BPM;
export const BEAT_WINDOW_MS = 150;
export const TEMPO_TIERS = [145, 152, 158, 165];

const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
// Chord roots per bar (8-bar loop): F, F, Db, Eb, F, F, Bb, C
const ROOTS = [41, 41, 37, 39, 41, 41, 46, 48];
const CHORDS = { 41: [65, 68, 72], 37: [65, 68, 73], 39: [63, 67, 70], 46: [65, 70, 74], 48: [64, 67, 72] };
// Original lead hooks (MIDI notes, 0 = rest), one entry per 16th step, 2 bars each
const HOOK_A = [
  77, 0, 77, 80, 0, 84, 0, 80, 82, 0, 80, 0, 77, 0, 75, 0,
  77, 0, 80, 0, 84, 0, 87, 84, 82, 0, 80, 82, 80, 0, 0, 0,
];
const HOOK_B = [
  72, 75, 77, 0, 80, 0, 77, 75, 73, 0, 77, 0, 80, 0, 82, 0,
  84, 0, 82, 80, 79, 0, 77, 0, 75, 77, 79, 0, 72, 0, 0, 0,
];

export class BeatAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.musicBus = null;
    this.duckBus = null;
    this.noiseBuf = null;
    this.pulse = null;
    this.running = false;
    this.paused = false;
    this.anchorTime = 0;
    this.nextStepTime = 0;
    this.stepIndex = 0; // absolute 16th step since start
    this.timer = null;
    this.calOnly = false;
    this.calOffsetSec = 0;
    this.lastTriggeredBeat = -1;
    this.bpm = BPM;
    this.targetBpm = BPM;
    this.intensity = 0;      // active layer level
    this.targetIntensity = 0;
    this.dropBars = 0;       // bars of "drop" energy left after a layer is added
    this.beats = [];         // tempo map: { t, n, dur, bpm }
    this.scheduledBeats = [];
    this.tempoLog = [];      // { t, bar, bpm, intensity, drop }
  }

  setCalibrationMs(ms) { this.calOffsetSec = (ms || 0) / 1000; }
  setIntensity(combo) {
    this.targetIntensity = combo >= 30 ? 3 : combo >= 20 ? 2 : combo >= 10 ? 1 : 0;
    this.targetBpm = TEMPO_TIERS[this.targetIntensity];
  }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10; comp.ratio.value = 4;
      comp.connect(this.ctx.destination);
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.6;
      this.master.connect(comp);
      this.musicBus = this.ctx.createGain(); this.musicBus.connect(this.master);
      this.duckBus = this.ctx.createGain(); this.duckBus.connect(this.musicBus); // bass/arp/lead: ducked on each kick
      const len = this.ctx.sampleRate * 1.0;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      // 25% pulse wave for the chiptune lead
      const N = 40, real = new Float32Array(N), imag = new Float32Array(N);
      for (let k = 1; k < N; k++) { real[k] = (2 / (k * Math.PI)) * Math.sin(Math.PI * k * 0.25); }
      this.pulse = this.ctx.createPeriodicWave(real, imag);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  start({ calOnly = false } = {}) {
    this.ensure();
    this.calOnly = calOnly;
    this.paused = false;
    if (this.running) return;
    this.running = true;
    const now = this.ctx.currentTime;
    this.anchorTime = now + 0.08;
    this.nextStepTime = this.anchorTime;
    this.stepIndex = 0;
    this.lastTriggeredBeat = -1;
    this.bpm = BPM; this.targetBpm = BPM;
    this.intensity = 0; this.targetIntensity = 0; this.dropBars = 0;
    this.beats = []; this.scheduledBeats = []; this.tempoLog = [];
    this.timer = setInterval(() => this.schedule(), 25);
    this.schedule();
  }

  stop() {
    this.running = false;
    this.paused = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }
  pause() { this.paused = true; if (this.ctx && this.ctx.state === 'running') this.ctx.suspend(); }
  resume() { this.paused = false; if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume(); }
  now() { return this.ctx ? this.ctx.currentTime : 0; }

  // position on the beat grid at ctx time t: { n: beat index, frac, dur }
  gridAt(t) {
    const b = this.beats;
    if (!b.length) return { n: 0, frac: 0, dur: BEAT_SEC, bpm: BPM };
    let lo = 0, hi = b.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (b[mid].t <= t) lo = mid; else hi = mid - 1; }
    const e = b[lo];
    const frac = (t - e.t) / e.dur;
    return { n: e.n, frac, dur: e.dur, bpm: e.bpm };
  }

  getBeatInfo() {
    if (!this.ctx || !this.running) return { beatNum: 0, phase: 0, deltaMs: 999, inWindow: false, bpm: this.bpm };
    const p = this.gridAt(this.ctx.currentTime - this.calOffsetSec);
    const pos = p.n + p.frac;
    const nearest = Math.round(pos);
    const deltaMs = (pos - nearest) * p.dur * 1000;
    const phase = ((p.frac % 1) + 1) % 1;
    return { beatNum: nearest, phase, deltaMs, inWindow: Math.abs(deltaMs) <= BEAT_WINDOW_MS, bpm: p.bpm, beatDur: p.dur };
  }

  getRawDeltaMs() {
    if (!this.ctx || !this.running) return 0;
    const p = this.gridAt(this.ctx.currentTime);
    const pos = p.n + p.frac;
    return (pos - Math.round(pos)) * p.dur * 1000;
  }

  pollBeatEvent() {
    if (!this.ctx || !this.running || this.paused) return -1;
    const p = this.gridAt(this.ctx.currentTime);
    const b = p.frac < 0 ? p.n - 1 : p.n + Math.floor(p.frac);
    if (b > this.lastTriggeredBeat && b >= 0) { this.lastTriggeredBeat = b; return b; }
    return -1;
  }

  schedule() {
    if (!this.running || !this.ctx || this.paused) return;
    const lookahead = 0.12;
    while (this.nextStepTime < this.ctx.currentTime + lookahead) {
      const abs = this.stepIndex;
      const s = abs % 16;          // step in bar
      const bar = Math.floor(abs / 16);
      const t = this.nextStepTime;
      if (s === 0) this.onBarStart(bar, t);
      const beatDur = 60 / this.bpm, stepDur = beatDur / 4;
      if (s % 4 === 0) {
        const n = abs / 4;
        this.beats.push({ t, n, dur: beatDur, bpm: this.bpm });
        if (this.beats.length > 256) this.beats.splice(0, 64);
        this.scheduledBeats.push({ t: +t.toFixed(4), n, bpm: this.bpm });
        if (this.scheduledBeats.length > 64) this.scheduledBeats.shift();
      }
      if (this.calOnly) { if (s % 4 === 0) this.kick(t, 0.85); }
      else this.playStep(bar, s, t, beatDur, stepDur);
      this.nextStepTime += stepDur;
      this.stepIndex++;
    }
  }

  // Bar boundary: the ONLY place tempo and layers change.
  onBarStart(bar, t) {
    let drop = false;
    if (this.targetBpm !== this.bpm) this.bpm = this.targetBpm;
    if (this.targetIntensity > this.intensity) { this.intensity = this.targetIntensity; drop = true; this.dropBars = 4; }
    else if (this.targetIntensity < this.intensity) { this.intensity = this.targetIntensity; this.dropBars = 0; }
    if (!this.calOnly && bar > 0 && bar % 8 === 0) { drop = true; this.dropBars = Math.max(this.dropBars, 4); }
    if (drop && !this.calOnly) { this.crash(t); this.impact(t); }
    if (this.dropBars > 0) this.dropBars--;
    this.tempoLog.push({ t: +t.toFixed(4), bar, bpm: this.bpm, intensity: this.intensity, drop });
    if (this.tempoLog.length > 64) this.tempoLog.shift();
  }

  playStep(bar, s, t, beatDur, stepDur) {
    const pos = bar % 8;                 // position in 8-bar phrase
    const build = pos === 7;             // last bar of each 8: build-up
    const phrase = Math.floor(bar / 8) % 2;
    const root = ROOTS[pos];
    const L = this.intensity;
    const isDrop = this.dropBars > 0 || L >= 3;

    // drums
    if (s % 4 === 0 && !(build && s >= 8)) {
      this.kick(t, 0.9);
      this.duck(t, beatDur);
    }
    if (build && s >= 8 && s % 2 === 0) this.kick(t, 0.5); // build: lighter kicks
    if ((s === 4 || s === 12) && !build) this.clap(t, 0.5);
    if (build) { // snare roll, getting louder
      if (s >= 4 || s % 2 === 0) this.snare(t, 0.12 + 0.32 * (s / 15));
    }
    if (s % 4 === 2) this.hat(t, 0.2, 0.16, true);           // offbeat open hat
    if (s % 2 === 0) this.hat(t, 0.07, 0.035, false);
    if (L >= 2 || isDrop) { if (s % 2 === 1) this.hat(t, 0.05, 0.03, false); if (s === 7 || s === 15) this.hat(t, 0.12, 0.12, true); }
    if (s === 0 && build) this.riser(t, stepDur * 16);

    // bass: pumping offbeat 8ths + 16th bounce
    if (!(build && s >= 12)) {
      const oct = (s % 4 === 2) ? 12 : 0;
      if (s % 2 === 1 || s % 4 === 2) this.bass(t, mtof(root + oct), stepDur * 1.6);
      else if (L >= 1 && s % 4 === 0) this.bass(t, mtof(root), stepDur * 0.9);
    }

    // arp (combo 10+)
    if (L >= 1 && !build) {
      const ch = CHORDS[root];
      const idx = [0, 1, 2, 1, 0, 2, 1, 2][s % 8];
      this.arp(t, mtof(ch[idx] + 12), stepDur * 0.8, 0.07);
    }

    // lead hook (always present, brighter in drops / high combo)
    const hook = phrase === 0 ? HOOK_A : HOOK_B;
    const li = (bar % 2) * 16 + s;
    const note = hook[li];
    if (note && !build) {
      const shift = root - 41; // follow the chord root
      this.lead(t, mtof(note + shift), stepDur * 1.6, isDrop ? 0.13 : 0.1);
      if (L >= 3) this.lead(t, mtof(note + shift + 12), stepDur * 1.2, 0.04);
    }
    // chord stab on drops
    if (isDrop && !build && (s === 0 || s === 6 || s === 10)) {
      for (const c of CHORDS[root]) this.stab(t, mtof(c), stepDur * 2.2);
    }
  }

  duck(t, beatDur) {
    const g = this.duckBus.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0.25, t);
    g.linearRampToValueAtTime(1.0, t + beatDur * 0.8);
  }

  kick(t, vol) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(190, t);
    o.frequency.exponentialRampToValueAtTime(46, t + 0.09);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    o.connect(g); g.connect(this.musicBus);
    o.start(t); o.stop(t + 0.21);
    // click
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 3000;
    const ng = this.ctx.createGain(); ng.gain.setValueAtTime(vol * 0.25, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.015);
    n.connect(f); f.connect(ng); ng.connect(this.musicBus); n.start(t); n.stop(t + 0.02);
  }

  clap(t, vol) {
    for (let i = 0; i < 3; i++) {
      const tt = t + i * 0.011;
      const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1400; f.Q.value = 0.8;
      const g = this.ctx.createGain();
      const v = i === 2 ? vol : vol * 0.6;
      g.gain.setValueAtTime(v, tt);
      g.gain.exponentialRampToValueAtTime(0.001, tt + (i === 2 ? 0.16 : 0.02));
      n.connect(f); f.connect(g); g.connect(this.musicBus);
      n.start(tt); n.stop(tt + 0.18);
    }
  }

  snare(t, vol) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2200;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    n.connect(f); f.connect(g); g.connect(this.musicBus);
    n.start(t); n.stop(t + 0.1);
    const o = this.ctx.createOscillator(), og = this.ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(150, t + 0.06);
    og.gain.setValueAtTime(vol * 0.6, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    o.connect(og); og.connect(this.musicBus); o.start(t); o.stop(t + 0.08);
  }

  hat(t, vol, dur, open) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = open ? 6500 : 8000;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f); f.connect(g); g.connect(this.musicBus);
    n.start(t); n.stop(t + dur + 0.01);
  }

  riser(t, dur) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(6000, t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t); g.gain.exponentialRampToValueAtTime(0.22, t + dur * 0.95);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    n.connect(f); f.connect(g); g.connect(this.musicBus);
    n.start(t); n.stop(t + dur + 0.01);
  }

  crash(t) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 4500;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.3, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    n.connect(f); f.connect(g); g.connect(this.musicBus);
    n.start(t); n.stop(t + 0.95);
  }

  impact(t) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(30, t + 0.5);
    g.gain.setValueAtTime(0.6, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
    o.connect(g); g.connect(this.musicBus); o.start(t); o.stop(t + 0.6);
  }

  bass(t, freq, dur) {
    const o = this.ctx.createOscillator(), o2 = this.ctx.createOscillator();
    const f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t);
    o2.type = 'square'; o2.frequency.setValueAtTime(freq / 2, t);
    f.type = 'lowpass'; f.Q.value = 4; f.frequency.setValueAtTime(900, t); f.frequency.exponentialRampToValueAtTime(220, t + dur);
    g.gain.setValueAtTime(0.2, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(f); o2.connect(f); f.connect(g); g.connect(this.duckBus);
    o.start(t); o.stop(t + dur + 0.01); o2.start(t); o2.stop(t + dur + 0.01);
  }

  arp(t, freq, dur, vol) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.setPeriodicWave(this.pulse); o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.duckBus);
    o.start(t); o.stop(t + dur + 0.01);
  }

  lead(t, freq, dur, vol) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.setPeriodicWave(this.pulse);
    o.frequency.setValueAtTime(freq, t);
    // tiny vibrato-free pitch blip at the start for chiptune bounce
    o.frequency.setValueAtTime(freq * 1.01, t); o.frequency.exponentialRampToValueAtTime(freq, t + 0.03);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.005);
    g.gain.setValueAtTime(vol, t + dur * 0.7); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.duckBus);
    o.start(t); o.stop(t + dur + 0.01);
  }

  stab(t, freq, dur) {
    const o = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t);
    f.type = 'lowpass'; f.frequency.setValueAtTime(3000, t); f.frequency.exponentialRampToValueAtTime(700, t + dur);
    g.gain.setValueAtTime(0.05, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(f); f.connect(g); g.connect(this.duckBus);
    o.start(t); o.stop(t + dur + 0.01);
  }

  sfxShot(onBeat, ricochet) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = ricochet ? 'sawtooth' : onBeat ? 'triangle' : 'square';
    o.frequency.setValueAtTime(ricochet ? 960 : onBeat ? 620 : 320, t);
    o.frequency.exponentialRampToValueAtTime(110, t + (onBeat ? 0.11 : 0.07));
    g.gain.setValueAtTime(onBeat ? 0.22 : 0.11, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.13);
  }

  sfxHit(perfect) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(perfect ? 1200 : 720, t);
    o.frequency.exponentialRampToValueAtTime(perfect ? 1800 : 480, t + 0.08);
    g.gain.setValueAtTime(perfect ? 0.2 : 0.1, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.1);
  }

  sfxHurt() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(160, t); o.frequency.linearRampToValueAtTime(60, t + 0.2);
    g.gain.setValueAtTime(0.28, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.23);
  }

  sfxDash() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(800, t); f.frequency.exponentialRampToValueAtTime(2800, t + 0.12);
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.2, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    n.connect(f); f.connect(g); g.connect(this.master);
    n.start(t); n.stop(t + 0.15);
  }
}
