// Touch twin-stick + keyboard/mouse input. Produces a command per frame (future: serialisable for online).
export class Input {
  constructor(canvas, els) {
    this.canvas = canvas;
    this.els = els; // { stick, knob, fireBtn, jumpBtn, dashBtn }
    this.move = { x: 0, y: 0 };
    this.lookDX = 0; this.lookDY = 0;
    this.fireHeld = false;
    this.firePressed = false; // edge, consumed by game
    this.jumpPressed = false;
    this.dashPressed = false;
    this.pointers = new Map(); // id -> { role, x, y, sx, sy }
    this.keys = new Set();
    this.mouseFire = false;
    this.isTouch = false;
    this.enabled = false;
    this.bind();
  }

  bind() {
    const opts = { passive: false };
    window.addEventListener('touchstart', () => { this.isTouch = true; document.body.classList.remove('desktop'); }, { passive: true });
    if (!('ontouchstart' in window)) document.body.classList.add('desktop');

    this.canvas.addEventListener('pointerdown', e => this.onDown(e), opts);
    window.addEventListener('pointermove', e => this.onMove(e), opts);
    window.addEventListener('pointerup', e => this.onUp(e), opts);
    window.addEventListener('pointercancel', e => this.onUp(e), opts);

    for (const [btn, act] of [[this.els.fireBtn, 'fire'], [this.els.jumpBtn, 'jump'], [this.els.dashBtn, 'dash']]) {
      btn.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); this.isTouch = true; btn.classList.add('pressed'); this.button(act, true); try { btn.setPointerCapture(e.pointerId); } catch {} }, opts);
      const rel = e => { btn.classList.remove('pressed'); if (act === 'fire') this.button('fire', false); };
      btn.addEventListener('pointerup', rel, opts);
      btn.addEventListener('pointercancel', rel, opts);
      btn.addEventListener('pointerleave', e => { if (e.buttons === 0) rel(e); }, opts);
    }

    window.addEventListener('keydown', e => {
      if (e.repeat) return;
      this.keys.add(e.code);
      if (e.code === 'Space') { e.preventDefault(); if (this.enabled) this.jumpPressed = true; }
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { if (this.enabled) this.dashPressed = true; }
    });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.reset(); });

    this.canvas.addEventListener('mousedown', e => {
      if (this.isTouch || !this.enabled) return;
      if (document.pointerLockElement !== this.canvas) { this.canvas.requestPointerLock?.(); return; }
      if (e.button === 0) { this.mouseFire = true; this.firePressed = true; }
    });
    window.addEventListener('mouseup', e => { if (e.button === 0) this.mouseFire = false; });
    document.addEventListener('mousemove', e => {
      if (document.pointerLockElement === this.canvas && this.enabled) {
        // clamp huge spikes some browsers emit right after locking
        const mx = Math.max(-80, Math.min(80, e.movementX || 0)), my = Math.max(-80, Math.min(80, e.movementY || 0));
        this.lookDX += mx; this.lookDY += my;
      }
    });
  }

  button(act, down) {
    if (!this.enabled) return;
    if (act === 'fire') { if (down && !this.fireHeld) this.firePressed = true; this.fireHeld = down; }
    if (down && act === 'jump') this.jumpPressed = true;
    if (down && act === 'dash') this.dashPressed = true;
  }

  onDown(e) {
    if (!this.enabled || e.pointerType === 'mouse') return;
    e.preventDefault();
    const W = window.innerWidth;
    const role = e.clientX < W * 0.45 ? 'stick' : 'look';
    // only one stick pointer and allow multiple look? one each is fine
    for (const p of this.pointers.values()) if (p.role === role) return;
    this.pointers.set(e.pointerId, { role, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
    if (role === 'stick') this.updateStick(e.clientX, e.clientY, e.clientX, e.clientY, true);
  }

  onMove(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    if (p.role === 'stick') {
      this.updateStick(p.sx, p.sy, e.clientX, e.clientY, false);
    } else {
      this.lookDX += e.clientX - p.x;
      this.lookDY += e.clientY - p.y;
    }
    p.x = e.clientX; p.y = e.clientY;
  }

  onUp(e) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (p.role === 'stick') { this.move.x = 0; this.move.y = 0; this.els.knob.style.transform = ''; }
  }

  updateStick(sx, sy, x, y, first) {
    const R = 48;
    let dx = x - sx, dy = y - sy;
    const len = Math.hypot(dx, dy);
    if (len > R) { dx *= R / len; dy *= R / len; }
    this.els.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const dead = 6;
    const l = Math.min(len, R);
    if (l < dead) { this.move.x = 0; this.move.y = 0; return; }
    const mag = (l - dead) / (R - dead);
    this.move.x = (dx / (len || 1)) * mag;
    this.move.y = (dy / (len || 1)) * mag;
  }

  // keyboard movement merged with stick
  getMove() {
    let x = this.move.x, y = this.move.y;
    if (this.keys.has('KeyA')) x -= 1;
    if (this.keys.has('KeyD')) x += 1;
    if (this.keys.has('KeyW')) y -= 1;
    if (this.keys.has('KeyS')) y += 1;
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    return { x, y };
  }

  consumeLook() { const r = { dx: this.lookDX, dy: this.lookDY }; this.lookDX = 0; this.lookDY = 0; return r; }
  isFiring() { return this.fireHeld || this.mouseFire; }
  reset() {
    this.pointers.clear(); this.move.x = 0; this.move.y = 0; this.els.knob.style.transform = '';
    this.fireHeld = false; this.mouseFire = false; this.firePressed = false; this.jumpPressed = false; this.dashPressed = false;
    this.lookDX = 0; this.lookDY = 0;
  }
}
