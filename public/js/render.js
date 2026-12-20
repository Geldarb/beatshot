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
