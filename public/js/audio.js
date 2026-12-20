// WebAudio synthwave generator + master beat clock (120 BPM).
// All gameplay beat timing comes from AudioContext.currentTime here.
export const BPM = 120;
export const BEAT_SEC = 60 / BPM; // 0.5 s
export const STEP_SEC = BEAT_SEC / 4; // 16th note = 0.125 s
export const BEAT_WINDOW_MS = 150;

const BASS_NOTES = [55, 55, 55, 55, 65.41, 65.41, 73.42, 73.42, 55, 55, 55, 55, 82.41, 82.41, 73.42, 65.41]; // A1 C2 D2 E2
const ARP_NOTES = [220, 261.63, 329.63, 440, 329.63, 261.63, 293.66, 329.63, 220, 261.63, 329.63, 392, 329.63, 293.66, 261.63, 196];
const LEAD_NOTES = [440, 0, 523.25, 0, 659.25, 0, 587.33, 523.25, 440, 0, 392, 0, 440, 0, 523.25, 0];

export class BeatAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.running = false;
    this.paused = false;
    this.anchorTime = 0; // AudioContext time of beat 0
    this.nextStepTime = 0;
    this.stepIndex = 0;
    this.timer = null;
    this.intensity = 0; // 0..3 based on combo
    this.calOnly = false;
    this.calOffsetSec = 0;
    this.onBeatCallbacks = [];
    this.lastTriggeredBeat = -1;
    this.scheduledBeats = []; // recent scheduled beat times (ctx seconds) for verification
  }

  setCalibrationMs(ms) { this.calOffsetSec = (ms || 0) / 1000; }
  setIntensity(combo) {
    this.intensity = combo >= 30 ? 3 : combo >= 20 ? 2 : combo >= 10 ? 1 : 0;
  }

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 0.25;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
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
    this.scheduledBeats.length = 0;
    this.timer = setInterval(() => this.schedule(), 25);
    this.schedule();
  }

  stop() {
    this.running = false;
    this.paused = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  pause() {
    this.paused = true;
    if (this.ctx && this.ctx.state === 'running') this.ctx.suspend();
  }

  resume() {
    this.paused = false;
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  now() { return this.ctx ? this.ctx.currentTime : 0; }

  // Beat phase: 0 right on the beat, 0..1 between beats, signed deltaMs to nearest beat
  getBeatInfo() {
    if (!this.ctx || !this.running) return { beatNum: 0, phase: 0, deltaMs: 999, inWindow: false };
    const t = this.ctx.currentTime - this.anchorTime - this.calOffsetSec;
    const exact = t / BEAT_SEC;
    const nearest = Math.round(exact);
    const deltaMs = (exact - nearest) * BEAT_SEC * 1000;
    const phase = ((exact % 1) + 1) % 1;
    return { beatNum: nearest, phase, deltaMs, inWindow: Math.abs(deltaMs) <= BEAT_WINDOW_MS };
  }

  // Raw signed offset to nearest beat without calibration (used by calibration screen)
  getRawDeltaMs() {
    if (!this.ctx || !this.running) return 0;
    const t = this.ctx.currentTime - this.anchorTime;
    const exact = t / BEAT_SEC;
    const nearest = Math.round(exact);
    return (exact - nearest) * BEAT_SEC * 1000;
  }

  // Called each render frame to fire gameplay beat events in sync with audio
  pollBeatEvent() {
    if (!this.ctx || !this.running || this.paused) return -1;
    const b = Math.floor((this.ctx.currentTime - this.anchorTime) / BEAT_SEC);
    if (b > this.lastTriggeredBeat && b >= 0) {
      this.lastTriggeredBeat = b;
      return b;
    }
    return -1;
  }

  schedule() {
    if (!this.running || !this.ctx || this.paused) return;
    const lookahead = 0.12;
    while (this.nextStepTime < this.ctx.currentTime + lookahead) {
      const s = this.stepIndex % 16;
      const t = this.nextStepTime;
      if (s % 4 === 0) {
        this.scheduledBeats.push(t);
        if (this.scheduledBeats.length > 32) this.scheduledBeats.shift();
        this.kick(t, this.calOnly ? 0.85 : 0.75);
      }
      if (!this.calOnly) {
        if (s === 4 || s === 12) this.snare(t, 0.42);
        if (s % 2 === 0 || this.intensity >= 2) this.hat(t, s % 2 === 0 ? 0.13 : 0.08);
        if (s % 2 === 0) this.bass(t, BASS_NOTES[s], STEP_SEC * 1.8);
        if (this.intensity >= 1) this.arp(t, ARP_NOTES[s], STEP_SEC * 0.9, 0.12);
        if (this.intensity >= 2 && (s === 2 || s === 10 || s === 14)) this.hat(t, 0.16, 0.09);
        if (this.intensity >= 3 && LEAD_NOTES[s]) this.lead(t, LEAD_NOTES[s], STEP_SEC * 1.7);
      }
      this.nextStepTime += STEP_SEC;
      this.stepIndex++;
    }
  }

  kick(t, vol) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(145, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.11);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.19);
  }

  snare(t, vol) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    n.connect(f); f.connect(g); g.connect(this.master);
    n.start(t); n.stop(t + 0.15);
  }

  hat(t, vol, dur = 0.04) {
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    n.connect(f); f.connect(g); g.connect(this.master);
    n.start(t); n.stop(t + dur + 0.01);
  }

  bass(t, freq, dur) {
    const o = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t);
    f.type = 'lowpass'; f.frequency.setValueAtTime(520, t); f.frequency.exponentialRampToValueAtTime(180, t + dur);
    g.gain.setValueAtTime(0.22, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(f); f.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.01);
  }

  arp(t, freq, dur, vol) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.01);
  }

  lead(t, freq, dur) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t);
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800;
    g.gain.setValueAtTime(0.09, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(f); f.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.01);
  }

  sfxShot(onBeat, ricochet) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = ricochet ? 'sawtooth' : onBeat ? 'triangle' : 'square';
    o.frequency.setValueAtTime(ricochet ? 960 : onBeat ? 620 : 320, t);
    o.frequency.exponentialRampToValueAtTime(110, t + (onBeat ? 0.11 : 0.07));
    g.gain.setValueAtTime(onBeat ? 0.28 : 0.14, t);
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
    g.gain.setValueAtTime(perfect ? 0.25 : 0.12, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.1);
  }

  sfxHurt() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(160, t); o.frequency.linearRampToValueAtTime(60, t + 0.2);
    g.gain.setValueAtTime(0.32, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + 0.23);
  }

  sfxDash() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const n = this.ctx.createBufferSource(); n.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.setValueAtTime(800, t); f.frequency.exponentialRampToValueAtTime(2800, t + 0.12);
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.22, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    n.connect(f); f.connect(g); g.connect(this.master);
    n.start(t); n.stop(t + 0.15);
  }
}
