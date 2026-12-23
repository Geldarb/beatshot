// Beatshot audio: original bright digital electro/dubstep track generated with WebAudio,
// plus the master beat clock. Tempo can change (145/152/158/165 BPM) but ONLY on bar
// boundaries inside the lookahead scheduler. Every beat time is recorded in a tempo map,
// and all gameplay beat timing reads that map via AudioContext.currentTime.
export const BPM = 145; // base tempo (also used for calibration)
export const BEAT_SEC = 60 / BPM;
export const BEAT_WINDOW_MS = 150;
export const TEMPO_TIERS = [145, 152, 158, 165];

const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
// Original harmony: chord roots per bar (8-bar loop): D, D, Bb, C, D, Eb, C, A
const ROOTS = [38, 38, 34, 36, 38, 39, 36, 33];
const CHORDS = { 38: [62, 65, 69], 34: [62, 65, 70], 36: [60, 64, 67], 39: [63, 67, 70], 33: [61, 64, 69] };
// Original digital lead hooks (MIDI notes, 0 = rest), one entry per 16th step, 2 bars each
const HOOK_A = [
  74, 74, 0, 77, 0, 81, 77, 0, 79, 0, 77, 0, 74, 0, 72, 74,
  77, 0, 81, 0, 86, 0, 84, 81, 79, 81, 79, 0, 77, 0, 0, 0,
];
const HOOK_B = [
  69, 0, 72, 74, 0, 77, 0, 74, 72, 74, 72, 0, 69, 0, 67, 0,
  69, 72, 0, 76, 0, 74, 72, 0, 69, 0, 72, 74, 0, 69, 0, 0,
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
      // master chain: bright EQ -> saturation -> brickwall-style limiter -> output
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20;
      limiter.attack.value = 0.002; limiter.release.value = 0.08;
      limiter.connect(this.ctx.destination);
      const sat = this.ctx.createWaveShaper();
      const curve = new Float32Array(2048);
      for (let i = 0; i < 2048; i++) { const x = (i / 2047) * 2 - 1; curve[i] = Math.tanh(1.6 * x) / Math.tanh(1.6); }
      sat.curve = curve; sat.oversample = '2x';
      sat.connect(limiter);
      const lowCut = this.ctx.createBiquadFilter(); lowCut.type = 'highpass'; lowCut.frequency.value = 28;
      const lowShelf = this.ctx.createBiquadFilter(); lowShelf.type = 'lowshelf'; lowShelf.frequency.value = 160; lowShelf.gain.value = -1.5;
      const presence = this.ctx.createBiquadFilter(); presence.type = 'peaking'; presence.frequency.value = 3200; presence.Q.value = 0.8; presence.gain.value = 2.5;
      const air = this.ctx.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 7000; air.gain.value = 4;
      lowCut.connect(lowShelf); lowShelf.connect(presence); presence.connect(air); air.connect(sat);
      this.limiter = limiter;
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.7;
      this.master.connect(lowCut);
      this.musicBus = this.ctx.createGain(); this.musicBus.connect(this.master);
      this.duckBus = this.ctx.createGain(); this.duckBus.connect(this.musicBus); // bass/pads/lead: strong sidechain on each kick
      const len = this.ctx.sampleRate * 1.0;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      // 25% pulse wave for the chiptune lead
      const N = 40, real = new Float32Array(N), imag = new Float32Array(N);
      for (let k = 1; k < N; k++) { real[k] = (2 / (k * Math.PI)) * Math.sin(Math.PI * k * 0.25); }
      this.pulse = this.ctx.createPeriodicWave(real, imag);
      const dc = new Float32Array(2048);
      for (let i = 0; i < 2048; i++) { const x = (i / 2047) * 2 - 1; dc[i] = Math.tanh(4 * x); }
      this.distCurve = dc;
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
    const phraseEnd = pos === 3 || pos === 7; // glitch/stutter fills at phrase ends

    // ---- drums ----
    if (s % 4 === 0 && !(build && s >= 8)) { this.kick(t, 1.0); this.duck(t, beatDur); }
    if (build && s >= 8 && s % 2 === 0) { this.kick(t, 0.55); this.duck(t, beatDur); }
    if ((s === 4 || s === 12) && !build) { this.snare(t, 0.55); this.clap(t, 0.35); }
    if (build && (s >= 4 || s % 2 === 0)) this.snare(t, 0.12 + 0.34 * (s / 15));
    if (s % 4 === 2) this.hat(t, 0.2, 0.14, true);
    this.hat(t, s % 2 === 0 ? 0.06 : 0.035, 0.025, false);  // bright 16th hats
    if (L >= 2 || isDrop) { if (s % 4 === 3) this.hat(t, 0.07, 0.02, false); if (s === 7 || s === 15) this.hat(t, 0.12, 0.1, true); }
    if (s === 0 && build) this.riser(t, stepDur * 16);

    // glitch/stutter fill: gated repeats over the last beat of phrase-end bars
    if (phraseEnd && s === 12 && !build) this.stutter(t, stepDur * 4, mtof(CHORDS[root][2] + 12), 8);
    if (build && s === 14) this.stutter(t, stepDur * 2, mtof(CHORDS[root][1] + 24), 4);

    // ---- bass ----
    if (isDrop) {
      // dubstep wobble growl: held notes with LFO-swept filter, rhythm varies per bar
      const wob = [1, 0.5, 0.5, 1, 0.25, 0.25, 0.5, 1][pos] * beatDur; // LFO period
      if (s === 0) this.growl(t, mtof(root - 12), beatDur * 1.5, wob, stepDur);
      if (s === 6) this.growl(t, mtof(root - 12), beatDur * 1.0, wob / 2, stepDur);
      if (s === 10) this.growl(t, mtof(root - 12 + (pos % 2 ? 3 : 0)), beatDur * 1.4, wob, stepDur);
    } else if (!(build && s >= 12)) {
      // electro bass: tight 16ths with octave jumps
      const oct = (s % 4 === 2 || s === 7 || s === 15) ? 12 : 0;
      if (s % 2 === 1 || s % 4 === 2) this.bass(t, mtof(root + oct), stepDur * 1.5);
    }

    // ---- supersaw chord stabs ----
    const stabPattern = isDrop ? [0, 3, 6, 8, 11, 14] : [0, 6, 10];
    if (!build && stabPattern.includes(s)) this.supersaw(t, CHORDS[root], stepDur * (isDrop ? 1.6 : 2.2), isDrop ? 0.075 : 0.05);

    // ---- arp (combo 10+) ----
    if (L >= 1 && !build) {
      const ch = CHORDS[root];
      const idx = [0, 2, 1, 2, 0, 1, 2, 1][s % 8];
      this.arp(t, mtof(ch[idx] + 24), stepDur * 0.6, 0.045);
    }

    // ---- digital lead hook ----
    const hook = phrase === 0 ? HOOK_A : HOOK_B;
    const note = hook[(bar % 2) * 16 + s];
    if (note && !build) {
      const shift = root - 38;
      this.lead(t, mtof(note + shift), stepDur * 1.4, isDrop ? 0.11 : 0.085);
      if (L >= 3) this.lead(t, mtof(note + shift + 12), stepDur * 1.0, 0.035);
    }
  }

  duck(t, beatDur) {
    const g = this.duckBus.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0.08, t);
    g.setValueAtTime(0.08, t + beatDur * 0.12);
    g.linearRampToValueAtTime(1.0, t + beatDur * 0.85);
  }

  kick(t, vol) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(240, t);
    o.frequency.exponentialRampToValueAtTime(52, t + 0.06);
    o.frequency.exponentialRampToValueAtTime(40, t + 0.22);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    const sh = this.ctx.createWaveShaper(); sh.curve = this.distCurve;
    o.connect(sh); sh.connect(g); g.connect(this.musicBus);
    o.start(t); o.stop(t + 0.25);
    // hard click transient
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 2500;
    const ng = this.ctx.createGain(); ng.gain.setValueAtTime(vol * 0.35, t); ng.gain.exponentialRampToValueAtTime(0.001, t + 0.012);
    n.connect(f); f.connect(ng); ng.connect(this.musicBus); n.start(t); n.stop(t + 0.015);
  }

  clap(t, vol) {
    for (let i = 0; i < 3; i++) {
      const tt = t + i * 0.01;
      const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.9;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(i === 2 ? vol : vol * 0.6, tt);
      g.gain.exponentialRampToValueAtTime(0.001, tt + (i === 2 ? 0.14 : 0.018));
      n.connect(f); f.connect(g); g.connect(this.musicBus);
      n.start(tt); n.stop(tt + 0.16);
    }
  }

  snare(t, vol) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1800;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol * 0.8, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    n.connect(f); f.connect(g); g.connect(this.musicBus);
    n.start(t); n.stop(t + 0.12);
    const o = this.ctx.createOscillator(), og = this.ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(260, t); o.frequency.exponentialRampToValueAtTime(170, t + 0.05);
    og.gain.setValueAtTime(vol * 0.7, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    o.connect(og); og.connect(this.musicBus); o.start(t); o.stop(t + 0.08);
  }

  hat(t, vol, dur, open) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = open ? 7500 : 9000;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f); f.connect(g); g.connect(this.musicBus);
    n.start(t); n.stop(t + dur + 0.01);
  }

  riser(t, dur) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 3;
    f.frequency.setValueAtTime(500, t); f.frequency.exponentialRampToValueAtTime(9000, t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t); g.gain.exponentialRampToValueAtTime(0.22, t + dur * 0.95);
    g.gain.linearRampToValueAtTime(0.0001, t + dur);
    n.connect(f); f.connect(g); g.connect(this.musicBus);
    n.start(t); n.stop(t + dur + 0.01);
    // rising digital tone
    const o = this.ctx.createOscillator(), og = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(1760, t + dur);
    og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(0.05, t + dur * 0.95); og.gain.linearRampToValueAtTime(0.0001, t + dur);
    o.connect(og); og.connect(this.musicBus); o.start(t); o.stop(t + dur + 0.01);
  }

  crash(t) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 5000;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.3, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1.0);
    n.connect(f); f.connect(g); g.connect(this.musicBus);
    n.start(t); n.stop(t + 1.05);
  }

  impact(t) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(28, t + 0.6);
    g.gain.setValueAtTime(0.6, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
    o.connect(g); g.connect(this.musicBus); o.start(t); o.stop(t + 0.7);
  }

  // gated repeats: the same short hit retriggered n times with alternating volume
  stutter(t, dur, freq, n) {
    const step = dur / n;
    for (let i = 0; i < n; i++) {
      const tt = t + i * step;
      const gate = i % 2 === 0 ? 1 : 0.55;
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = 'sawtooth'; o.frequency.setValueAtTime(freq * (i >= n - 2 ? 1.5 : 1), tt);
      const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2500; f.Q.value = 1.5;
      g.gain.setValueAtTime(0.12 * gate, tt);
      g.gain.setValueAtTime(0.12 * gate, tt + step * 0.5);
      g.gain.linearRampToValueAtTime(0.0001, tt + step * 0.7);
      o.connect(f); f.connect(g); g.connect(this.musicBus);
      o.start(tt); o.stop(tt + step * 0.75);
      const nb = this.ctx.createBufferSource(); nb.buffer = this.noiseBuf;
      const nf = this.ctx.createBiquadFilter(); nf.type = 'highpass'; nf.frequency.value = 6000;
      const ng = this.ctx.createGain(); ng.gain.setValueAtTime(0.08 * gate, tt); ng.gain.linearRampToValueAtTime(0.0001, tt + step * 0.4);
      nb.connect(nf); nf.connect(ng); ng.connect(this.musicBus); nb.start(tt); nb.stop(tt + step * 0.45);
    }
  }

  bass(t, freq, dur) {
    const o = this.ctx.createOscillator(), o2 = this.ctx.createOscillator();
    const f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t);
    o2.type = 'square'; o2.frequency.setValueAtTime(freq, t);
    f.type = 'lowpass'; f.Q.value = 6; f.frequency.setValueAtTime(2600, t); f.frequency.exponentialRampToValueAtTime(400, t + dur);
    g.gain.setValueAtTime(0.2, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(f); o2.connect(f); f.connect(g); g.connect(this.duckBus);
    o.start(t); o.stop(t + dur + 0.01); o2.start(t); o2.stop(t + dur + 0.01);
  }

  // dubstep growl: detuned saws -> distortion -> LFO-wobbled lowpass (+ formant-ish bandpass)
  growl(t, freq, dur, lfoPeriod) {
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 9;
    f.frequency.setValueAtTime(900, t);
    const lfo = this.ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.setValueAtTime(1 / lfoPeriod, t);
    const lfoAmt = this.ctx.createGain(); lfoAmt.gain.setValueAtTime(800, t);
    lfo.connect(lfoAmt); lfoAmt.connect(f.frequency);
    const dist = this.ctx.createWaveShaper(); dist.curve = this.distCurve; dist.oversample = '2x';
    const bp = this.ctx.createBiquadFilter(); bp.type = 'peaking'; bp.frequency.value = 1400; bp.Q.value = 1.2; bp.gain.value = 6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.2, t + 0.01);
    g.gain.setValueAtTime(0.2, t + dur * 0.85); g.gain.linearRampToValueAtTime(0.0001, t + dur);
    for (const det of [-14, 0, 14]) {
      const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t); o.detune.setValueAtTime(det, t);
      o.connect(dist); o.start(t); o.stop(t + dur + 0.02);
    }
    const sub = this.ctx.createOscillator(); sub.type = 'sine'; sub.frequency.setValueAtTime(freq, t); // keep the low end solid
    const sg = this.ctx.createGain(); sg.gain.setValueAtTime(0.5, t);
    sub.connect(sg); sg.connect(dist); sub.start(t); sub.stop(t + dur + 0.02);
    dist.connect(f); f.connect(bp); bp.connect(g); g.connect(this.duckBus);
    lfo.start(t); lfo.stop(t + dur + 0.02);
  }

  supersaw(t, chord, dur, vol) {
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 1;
    f.frequency.setValueAtTime(9000, t); f.frequency.exponentialRampToValueAtTime(2500, t + dur);
    const hp = this.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 250;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.004);
    g.gain.setValueAtTime(vol, t + dur * 0.6); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    for (const m of chord) for (const det of [-22, -9, 0, 9, 22]) {
      const o = this.ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(mtof(m), t); o.detune.setValueAtTime(det, t);
      o.connect(f); o.start(t); o.stop(t + dur + 0.02);
    }
    f.connect(hp); hp.connect(g); g.connect(this.duckBus);
  }

  arp(t, freq, dur, vol) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'square'; o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.duckBus);
    o.start(t); o.stop(t + dur + 0.01);
  }

  lead(t, freq, dur, vol) {
    const o = this.ctx.createOscillator(), o2 = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t);
    o2.type = 'square'; o2.frequency.setValueAtTime(freq, t); o2.detune.setValueAtTime(12, t);
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(7000, t); f.Q.value = 2;
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.004);
    g.gain.setValueAtTime(vol * 0.8, t + dur * 0.6); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(f); o2.connect(f); f.connect(g); g.connect(this.duckBus);
    o.start(t); o.stop(t + dur + 0.01); o2.start(t); o2.stop(t + dur + 0.01);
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
