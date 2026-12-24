// Three.js rendering: neon arena, enemies, projectiles, cheap fake bloom (additive sprites). No postprocessing.
import * as THREE from 'three';

export const QUALITY = {
  low: { pr: 1.0, glow: false },
  med: { pr: 1.25, glow: true },
  high: { pr: 1.5, glow: true },
};

let glowTex = null;
export function getGlowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.25, 'rgba(255,255,255,0.55)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

export function makeGlow(color, scale, opacity = 0.8) {
  const m = new THREE.SpriteMaterial({ map: getGlowTexture(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity });
  const s = new THREE.Sprite(m); s.scale.setScalar(scale); return s;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x04020a, 1);
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x0a0420, 0.028);
    this.camera = new THREE.PerspectiveCamera(75, 1, 0.1, 200);
    this.camera.rotation.order = 'YXZ';
    this.quality = 'high';
    this.buildArena();
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  setQuality(q) {
    this.quality = QUALITY[q] ? q : 'high';
    const pr = Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].pr);
    this.renderer.setPixelRatio(pr);
    this.glowGroup.visible = QUALITY[this.quality].glow;
    this.resize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  buildArena() {
    const S = 44; this.arenaHalf = S / 2 - 0.6;
    // floor: black with a grid shader whose lines pulse magenta/cyan on the beat
    this.floorUniforms = { uPulse: { value: 0 }, uHue: { value: 0 } };
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(S, S), new THREE.ShaderMaterial({
      uniforms: this.floorUniforms,
      vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `
        varying vec2 vP; uniform float uPulse; uniform float uHue;
        void main(){
          vec2 g = abs(fract(vP / 2.0 - 0.5) - 0.5) / fwidth(vP / 2.0);
          float line = 1.0 - min(min(g.x, g.y), 1.0);
          vec2 gg = abs(fract(vP / 8.0 - 0.5) - 0.5) / fwidth(vP / 8.0);
          float big = 1.0 - min(min(gg.x, gg.y), 1.0);
          vec3 mag = vec3(1.0, 0.18, 0.8), cya = vec3(0.15, 0.92, 1.0);
          vec3 col = mix(mag, cya, step(0.0, sin(floor(vP.x / 8.0) * 1.7 + floor(vP.y / 8.0) * 2.3 + uHue)));
          float d = length(vP) / 30.0;
          float fade = clamp(1.0 - d * 0.6, 0.25, 1.0);
          vec3 base = vec3(0.012, 0.006, 0.03);
          vec3 c = base + col * (line * (0.28 + 0.75 * uPulse) + big * (0.25 + 0.9 * uPulse)) * fade;
          gl_FragColor = vec4(c, 1.0);
        }`,
    }));
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);

    // walls with glowing edges
    this.edgeMats = [];
    const wallMat = new THREE.MeshBasicMaterial({ color: 0x0a0620 });
    const H = 7;
    const mkWall = (x, z, w, d) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, H, d), wallMat);
      m.position.set(x, H / 2, z); this.scene.add(m);
      const em = new THREE.LineBasicMaterial({ color: 0xff3fd0, transparent: true, opacity: 0.8 });
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), em);
      e.position.copy(m.position); this.scene.add(e); this.edgeMats.push(em);
    };
    const t = 0.5;
    mkWall(0, -S / 2, S, t); mkWall(0, S / 2, S, t); mkWall(-S / 2, 0, t, S); mkWall(S / 2, 0, t, S);
    // neon strips along wall tops and horizon lines
    const strip = (color, y) => {
      const mat = new THREE.MeshBasicMaterial({ color });
      for (const [x, z, w, d] of [[0, -S / 2 + 0.3, S, 0.12], [0, S / 2 - 0.3, S, 0.12], [-S / 2 + 0.3, 0, 0.12, S], [S / 2 - 0.3, 0, 0.12, S]]) {
        const s = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, d), mat); s.position.set(x, y, z); this.scene.add(s);
      }
    };
    strip(0x3ff0ff, 3.2); strip(0xff3fd0, H - 0.1);

    // pillars for cover-ish visual interest
    this.pillars = [];
    for (const [x, z] of [[-9, -9], [9, -9], [-9, 9], [9, 9]]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1.6, 6, 1.6), wallMat); m.position.set(x, 3, z); this.scene.add(m);
      const em = new THREE.LineBasicMaterial({ color: 0x3ff0ff, transparent: true, opacity: 0.9 });
      const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), em); e.position.copy(m.position); this.scene.add(e); this.edgeMats.push(em);
      this.pillars.push({ x, z, r: 1.2 });
    }

    // synthwave sun on the far wall
    const sun = new THREE.Mesh(new THREE.CircleGeometry(6, 32), new THREE.ShaderMaterial({
      transparent: true,
      vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying vec2 vU; void main(){ float y = vU.y; float stripes = step(0.35, fract(y * 9.0)) ; float cut = y > 0.5 ? 1.0 : stripes; vec3 c = mix(vec3(1.0,0.75,0.2), vec3(1.0,0.15,0.65), y); gl_FragColor = vec4(c, cut * 0.9); }',
    }));
    sun.position.set(0, 4.2, -S / 2 + 0.3); this.scene.add(sun);

    this.glowGroup = new THREE.Group(); this.scene.add(this.glowGroup);
    for (const [x, z] of this.pillars.map(p => [p.x, p.z])) {
      const g = makeGlow(0x3ff0ff, 5, 0.35); g.position.set(x, 5.5, z); this.glowGroup.add(g);
    }
    const sg = makeGlow(0xff3f9a, 18, 0.45); sg.position.set(0, 4.2, -S / 2 + 0.5); this.glowGroup.add(sg);
  }

  // beat: 0..1 pulse amount (1 right on the beat)
  updateBeat(pulse, beatNum) {
    this.floorUniforms.uPulse.value = pulse;
    this.floorUniforms.uHue.value = Math.floor(beatNum / 4) * 0.8;
    for (const m of this.edgeMats) m.opacity = 0.55 + 0.45 * pulse;
  }

  render() { this.renderer.render(this.scene, this.camera); }
}

// --- enemy meshes ---
export function buildRusher() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshBasicMaterial({ color: 0x22143f });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xff3fd0 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.1, 0.6), bodyMat); body.position.y = 1.15; g.add(body);
  g.add(new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry), edgeMat).translateY(1.15));
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.45, 0.5), bodyMat); head.position.y = 1.98; g.add(head);
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x3ff0ff });
  const eye = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 0.05), eyeMat); eye.position.set(0, 2.0, 0.27); g.add(eye);
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.65, 0.28), bodyMat); leg.position.set(s * 0.22, 0.32, 0); g.add(leg);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.8, 0.22), bodyMat); arm.position.set(s * 0.58, 1.15, 0.05); arm.rotation.x = -0.5; g.add(arm);
  }
  // weak-spot core (front chest)
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xff9a2a });
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), coreMat); core.position.set(0, 1.25, 0.33); g.add(core);
  const coreGlow = makeGlow(0xff8a1a, 1.1, 0.9); coreGlow.position.copy(core.position); g.add(coreGlow);
  return { group: g, core, coreGlow, edgeMat, bodyMat, eyeMat, height: 2.2 };
}

export function buildDrone() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshBasicMaterial({ color: 0x10203a });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x3ff0ff });
  const body = new THREE.Mesh(new THREE.OctahedronGeometry(0.6), bodyMat); body.position.y = 1.8; g.add(body);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(body.geometry), edgeMat); edges.position.y = 1.8; g.add(edges);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0xff3fd0 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.04, 6, 24), ringMat); ring.position.y = 1.8; ring.rotation.x = Math.PI / 2; g.add(ring);
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xff9a2a });
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), coreMat); core.position.y = 1.8; g.add(core);
  const coreGlow = makeGlow(0xff8a1a, 1.3, 0.9); coreGlow.position.copy(core.position); g.add(coreGlow);
  return { group: g, core, coreGlow, edgeMat, bodyMat, ringMat, height: 2.4 };
}

export function buildProjectile() {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), new THREE.MeshBasicMaterial({ color: 0xff4fd8 }));
  m.add(makeGlow(0xff3fd0, 1.4, 0.8));
  return m;
}

// --- v0.1 meshes ---
function edged(geo, bodyMat, edgeMat, x, y, z) {
  const m = new THREE.Mesh(geo, bodyMat); m.position.set(x, y, z);
  const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat); e.position.set(x, y, z);
  return [m, e];
}

export function buildTank() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshBasicMaterial({ color: 0x2a1230 });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xffb347 });
  g.add(...edged(new THREE.BoxGeometry(1.8, 1.6, 1.3), bodyMat, edgeMat, 0, 1.5, 0));
  g.add(...edged(new THREE.BoxGeometry(0.8, 0.6, 0.8), bodyMat, edgeMat, 0, 2.6, 0));
  const eye = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.12, 0.05), new THREE.MeshBasicMaterial({ color: 0xff3f6f })); eye.position.set(0, 2.65, 0.42); g.add(eye);
  for (const s of [-1, 1]) {
    g.add(...edged(new THREE.BoxGeometry(0.5, 1.0, 0.6), bodyMat, edgeMat, s * 0.7, 0.5, 0));
    g.add(...edged(new THREE.BoxGeometry(0.45, 1.3, 0.5), bodyMat, edgeMat, s * 1.15, 1.5, 0.1));
  }
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), new THREE.MeshBasicMaterial({ color: 0xff9a2a })); core.position.set(0, 1.6, 0.68); g.add(core);
  const coreGlow = makeGlow(0xff8a1a, 1.8, 0.9); coreGlow.position.copy(core.position); g.add(coreGlow);
  return { group: g, core, coreGlow, edgeMat, bodyMat, height: 3.0 };
}

// Bigger, brighter drone so distant shooters read clearly, with a floating marker above.
export function buildShooter() {
  const d = buildDrone();
  d.group.scale.setScalar(1.35);
  const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.22), new THREE.MeshBasicMaterial({ color: 0x3ff0ff }));
  marker.position.y = 2.9; d.group.add(marker);
  const mg = makeGlow(0x3ff0ff, 1.4, 0.8); mg.position.y = 2.9; d.group.add(mg);
  d.core.scale.setScalar(1.3);
  d.marker = marker;
  return d;
}

export function buildBoss() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshBasicMaterial({ color: 0x1a0f33 });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xff3fd0 });
  g.add(...edged(new THREE.BoxGeometry(3.6, 3.0, 2.2), bodyMat, edgeMat, 0, 3.6, 0));
  g.add(...edged(new THREE.BoxGeometry(1.6, 1.2, 1.4), bodyMat, edgeMat, 0, 5.8, 0.2));
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x3ff0ff });
  const eye = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.22, 0.06), eyeMat); eye.position.set(0, 5.9, 0.92); g.add(eye);
  const shoulders = [];
  for (const s of [-1, 1]) {
    g.add(...edged(new THREE.BoxGeometry(1.4, 1.3, 1.6), bodyMat, edgeMat, s * 2.6, 4.6, 0));
    g.add(...edged(new THREE.BoxGeometry(0.9, 3.2, 1.0), bodyMat, edgeMat, s * 2.9, 2.4, 0.2));
    g.add(...edged(new THREE.BoxGeometry(1.2, 2.2, 1.4), bodyMat, edgeMat, s * 1.1, 1.1, 0));
    // shoulder weak spots (open on certain beats)
    const c = new THREE.Mesh(new THREE.SphereGeometry(0.45, 14, 10), new THREE.MeshBasicMaterial({ color: 0xff9a2a }));
    c.position.set(s * 2.6, 4.6, 0.85); g.add(c);
    const cg = makeGlow(0xff8a1a, 2.6, 0.9); cg.position.copy(c.position); g.add(cg);
    shoulders.push({ core: c, glow: cg });
  }
  // chest core (always a weak spot)
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff9a2a }));
  core.position.set(0, 3.7, 1.15); g.add(core);
  const coreGlow = makeGlow(0xff8a1a, 3.4, 0.9); coreGlow.position.copy(core.position); g.add(coreGlow);
  return { group: g, core, coreGlow, shoulders, edgeMat, bodyMat, eyeMat, height: 6.5 };
}

export function buildDoor(color) {
  const g = new THREE.Group();
  const frame = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.12, 8, 32), new THREE.MeshBasicMaterial({ color }));
  frame.position.y = 1.9; g.add(frame);
  const inner = new THREE.Mesh(new THREE.CircleGeometry(1.4, 32), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28, side: THREE.DoubleSide }));
  inner.position.y = 1.9; g.add(inner);
  const glow = makeGlow(color, 5, 0.7); glow.position.y = 1.9; g.add(glow);
  return g;
}

export function buildWall() {
  const m = new THREE.Mesh(new THREE.BoxGeometry(5, 3, 0.25), new THREE.MeshBasicMaterial({ color: 0x3ff0ff, transparent: true, opacity: 0.35 }));
  m.position.y = 1.5;
  const e = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry), new THREE.LineBasicMaterial({ color: 0x9ffcff })); e.position.y = 1.5;
  const g = new THREE.Group(); g.add(m, e); return g;
}

export function buildGrenade() {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffb347 }));
  m.add(makeGlow(0xffb347, 1.2, 0.9));
  return m;
}

export function buildDecoy() {
  const g = new THREE.Group();
  const m = new THREE.Mesh(new THREE.CapsuleGeometry ? new THREE.CapsuleGeometry(0.4, 1.0, 4, 8) : new THREE.CylinderGeometry(0.4, 0.4, 1.6, 8), new THREE.MeshBasicMaterial({ color: 0x3ff0ff, transparent: true, opacity: 0.45 }));
  m.position.y = 1.0; g.add(m);
  const gl = makeGlow(0x3ff0ff, 2.5, 0.6); gl.position.y = 1.0; g.add(gl);
  return g;
}

export function buildRingFx(color) {
  const m = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.0, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.05;
  return m;
}
