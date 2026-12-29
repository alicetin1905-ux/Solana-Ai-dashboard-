import * as T from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { AgentId, RadarRow, SourceHealth } from '../../../shared/types.ts';
import type { Node, Tone, Traffic } from '../flows.ts';
import { type Figure, figure, HUE } from './figures.ts';

export const TONE: Record<Tone, string> = { data: '#38bdd8', good: '#2fe09a', warn: '#ffb02e', bad: '#ff5f66', ai: '#b69bff' };
const IDS = Object.keys(HUE) as AgentId[];
/** Where each agent floats, as a share of half the width and height. Corners stay free for the panels. */
const WIDE: Record<AgentId, [number, number]> = { discovery: [-0.37, 0.64], alpha: [0, 0.76], creator: [0.37, 0.64], security: [0.77, 0.17], risk: [0.57, -0.13], entry: [0.4, -0.62], recovery: [0.135, -0.68], runner: [-0.135, -0.68], learning: [-0.4, -0.62], reporting: [-0.57, -0.13], smart_money: [-0.77, 0.17] };
const TALL: Record<AgentId, [number, number]> = { alpha: [0, 0.69], discovery: [-0.7, 0.58], creator: [0.7, 0.58], smart_money: [-0.7, 0.27], security: [0.7, 0.27], reporting: [-0.7, -0.04], risk: [0.7, -0.04], learning: [-0.7, -0.35], entry: [0.7, -0.35], runner: [-0.7, -0.66], recovery: [0.7, -0.66] };
const FOV = 38; const DIST = 26; const HALF = Math.tan(FOV / 2 * Math.PI / 180) * DIST; const MAX = 700; const TRAIL = 9; const SPREAD = 2000; const CAP = 18;

const NOISE = `vec3 h3(vec3 p){p=vec3(dot(p,vec3(127.1,311.7,74.7)),dot(p,vec3(269.5,183.3,246.1)),dot(p,vec3(113.5,271.9,124.6)));return -1.+2.*fract(sin(p)*43758.5453);}
float ns(vec3 p){vec3 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);return mix(mix(mix(dot(h3(i),f),dot(h3(i+vec3(1,0,0)),f-vec3(1,0,0)),u.x),mix(dot(h3(i+vec3(0,1,0)),f-vec3(0,1,0)),dot(h3(i+vec3(1,1,0)),f-vec3(1,1,0)),u.x),u.y),mix(mix(dot(h3(i+vec3(0,0,1)),f-vec3(0,0,1)),dot(h3(i+vec3(1,0,1)),f-vec3(1,0,1)),u.x),mix(dot(h3(i+vec3(0,1,1)),f-vec3(0,1,1)),dot(h3(i+vec3(1,1,1)),f-vec3(1,1,1)),u.x),u.y),u.z);}`;
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return () => { h = Math.imul(h ^ (h >>> 15), 2246822519); h = Math.imul(h ^ (h >>> 13), 3266489917); return ((h ^= h >>> 16) >>> 0) / 4294967296; }; };

interface Link { curve: T.QuadraticBezierCurve3; line: T.Line<T.BufferGeometry, T.LineBasicMaterial>; arc: T.Line<T.BufferGeometry, T.LineBasicMaterial>; heat: number; zap: number; base: T.Color; hot: T.Color }
interface Packet { link: Link; back: boolean; at: number; ms: number; size: number; color: T.Color; seed: number; done?: () => void }
export interface Stage { send: (t: Traffic[]) => void; tokens: (r: RadarRow[]) => void; sources: (s: SourceHealth[]) => void; mood: (regime: string) => void; calm: (on: boolean) => void; focus: (id: AgentId | null) => void; /** light in percent */ glow: (pct: number) => void; dispose: () => void }

/** Draws the scene. It holds no data of its own: every flying particle comes in through `send`. */
export function createStage(canvas: HTMLCanvasElement, place: (id: AgentId | 'market', x: number, y: number, r: number) => void): Stage {
  const gl = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); gl.setClearColor('#0b0e14');
  const scene = new T.Scene(); scene.background = new T.Color('#0b0e14'); const cam = new T.PerspectiveCamera(FOV, 1, 0.1, 200);
  scene.add(new T.AmbientLight('#8fa8d8', 0.9)); const key = new T.DirectionalLight('#ffffff', 2.2); key.position.set(6, 10, 14); const fill = new T.PointLight('#38bdd8', 90, 40); fill.position.set(0, 0, 1); scene.add(key, fill);
  const composer = new EffectComposer(gl, new T.WebGLRenderTarget(256, 256, { type: T.HalfFloatType, samples: 4 })); const bloom = new UnrealBloomPass(new T.Vector2(256, 256), 0.6, 0.2, 0.55); (bloom.compositeMaterial.uniforms.bloomFactors as T.IUniform<number[]>).value = [1, 0.7, 0.3, 0.06, 0]; // tight glow, no haze over the background
  composer.addPass(new RenderPass(scene, cam)); composer.addPass(bloom); composer.addPass(new OutputPass());

  // --- the market agent: a living core, with one point per tracked token around it
  const core = new T.Group(); scene.add(core); const uni = { uT: { value: 0 }, uHeat: { value: 0 }, uA: { value: new T.Color('#1fb6d9') }, uB: { value: new T.Color('#7a5cff') } };
  const orb = new T.Mesh(new T.IcosahedronGeometry(1.75, 24), new T.ShaderMaterial({ uniforms: uni, vertexShader: `uniform float uT,uHeat;varying float vN;varying vec3 vP,vV;${NOISE}void main(){float a=ns(normal*1.6+uT*.22);float b=ns(normal*4.2-uT*.35);vN=a+b*.45;vec3 p=position+normal*(vN*(.42+uHeat*.35));vec4 m=modelViewMatrix*vec4(p,1.);vP=normalize(normalMatrix*normal);vV=normalize(-m.xyz);gl_Position=projectionMatrix*m;}`, fragmentShader: `uniform vec3 uA,uB;uniform float uHeat,uT;varying float vN;varying vec3 vP,vV;void main(){float f=pow(1.-max(dot(vP,vV),0.),2.2);float v=smoothstep(.02,.0,abs(fract(vN*5.+uT*.12)-.5)-.03);vec3 c=mix(uA,uB,smoothstep(-.35,.45,vN));float e=smoothstep(.93,.6,dot(vP,vV));gl_FragColor=vec4(c*(.05+f*1.25+v*e*(.45+uHeat*.7)),1.);}` })); core.add(orb);
  const cage = new T.LineSegments(new T.WireframeGeometry(new T.IcosahedronGeometry(2.45, 1)), new T.LineBasicMaterial({ color: '#4d7fb8', transparent: true, opacity: 0.22, blending: T.AdditiveBlending, depthWrite: false })); core.add(cage);
  const hoops = [2.75, 3.05, 4.55].map((r, i) => { const h = new T.Mesh(new T.TorusGeometry(r, i === 2 ? 0.012 : 0.02, 6, 160, i === 2 ? Math.PI * 2 : Math.PI * 1.6), new T.MeshBasicMaterial({ color: i === 1 ? '#7a5cff' : '#2fa9c9', transparent: true, opacity: 0.55, blending: T.AdditiveBlending, depthWrite: false })); core.add(h); return h; });
  const swarm = new T.Points(new T.BufferGeometry(), new T.ShaderMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending, uniforms: { uT: uni.uT, uPx: { value: 1 } }, vertexShader: 'attribute vec4 orbit;attribute vec3 tint;attribute float size;uniform float uT,uPx;varying vec3 vC;void main(){float a=orbit.y+uT*orbit.w;vec3 p=vec3(cos(a),0.,sin(a))*orbit.x;float c=cos(orbit.z),s=sin(orbit.z);p=vec3(p.x*c-p.y*s,p.x*s+p.y*c,p.z);vec4 m=modelViewMatrix*vec4(p,1.);vC=tint;gl_PointSize=size*uPx/-m.z;gl_Position=projectionMatrix*m;}', fragmentShader: 'varying vec3 vC;void main(){float d=length(gl_PointCoord-.5);gl_FragColor=vec4(vC,smoothstep(.5,.05,d));}' })); swarm.frustumCulled = false; swarm.visible = false; core.add(swarm);

  // --- backdrop
  const dust = new T.BufferGeometry(); { const r = hash('dust'); const p = new Float32Array(900 * 3); for (let i = 0; i < 900; i++) p.set([(r() - 0.5) * 70, (r() - 0.5) * 44, -6 - r() * 26], i * 3); dust.setAttribute('position', new T.BufferAttribute(p, 3)); }
  const stars = new T.Points(dust, new T.PointsMaterial({ color: '#5a7196', size: 0.075, transparent: true, opacity: 0.75, depthWrite: false })); scene.add(stars);

  // --- agents, sources and their links to the core
  const links = new Map<Node, Link>(); const figs = new Map<AgentId, { f: Figure; t: number; heat: number; veto: number; home: T.Vector3 }>(); const beacons = new Map<string, T.Mesh<T.OctahedronGeometry, T.MeshStandardMaterial>>();
  const mkLink = (id: Node, hue: string) => { const mat = (o: number) => new T.LineBasicMaterial({ transparent: true, opacity: o, blending: T.AdditiveBlending, depthWrite: false }); const l: Link = { curve: new T.QuadraticBezierCurve3(new T.Vector3(), new T.Vector3(), new T.Vector3()), line: new T.Line(new T.BufferGeometry(), mat(1)), arc: new T.Line(new T.BufferGeometry().setFromPoints(Array.from({ length: 34 }, () => new T.Vector3())), mat(0)), heat: 0, zap: 0, base: new T.Color(hue), hot: new T.Color(TONE.data) }; l.arc.frustumCulled = false; scene.add(l.line, l.arc); links.set(id, l); return l; };
  for (const [i, id] of IDS.entries()) { const f = figure(id); scene.add(f.root); figs.set(id, { f, t: i * 3.7, heat: 0, veto: 0, home: new T.Vector3() }); mkLink(id, HUE[id]); }
  const bend = (l: Link, from: T.Vector3, bow: number) => { const dir = from.clone().setZ(0).normalize(); const start = dir.clone().multiplyScalar(2.1 * core.scale.x); const mid = start.clone().lerp(from, 0.5).add(new T.Vector3(-dir.y, dir.x, 0.6).multiplyScalar(bow)); l.curve.v0.copy(start); l.curve.v1.copy(mid); l.curve.v2.copy(from); l.line.geometry.dispose(); l.line.geometry = new T.BufferGeometry().setFromPoints(l.curve.getPoints(40)); };

  // --- particles
  const pos = new Float32Array(MAX * TRAIL * 3); const col = new Float32Array(MAX * TRAIL * 3); const siz = new Float32Array(MAX * TRAIL); const pg = new T.BufferGeometry(); pg.setAttribute('position', new T.BufferAttribute(pos, 3)); pg.setAttribute('tint', new T.BufferAttribute(col, 3)); pg.setAttribute('size', new T.BufferAttribute(siz, 1));
  const parts = new T.Points(pg, new T.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: T.AdditiveBlending, uniforms: { uPx: { value: 1 } }, vertexShader: 'attribute vec3 tint;attribute float size;uniform float uPx;varying vec3 vC;void main(){vC=tint;vec4 m=modelViewMatrix*vec4(position,1.);gl_PointSize=size*uPx/-m.z;gl_Position=projectionMatrix*m;}', fragmentShader: 'varying vec3 vC;void main(){float d=length(gl_PointCoord-.5);gl_FragColor=vec4(vC,smoothstep(.5,.0,d));}' })); parts.frustumCulled = false; scene.add(parts);
  let packets: Packet[] = []; let still = false; let focus: AgentId | null = null; const mood = { a: new T.Color('#1fb6d9'), b: new T.Color('#7a5cff') }; let coreHeat = 0;

  // --- size and quality
  let w = 0; let h = 0; let level = 0; let figScale = 1;
  const layout = () => {
    w = canvas.clientWidth; h = canvas.clientHeight; if (!w || !h) return; const px = Math.min(devicePixelRatio, [2, 1.25, 1, 0.7][level]!); gl.setPixelRatio(px); gl.setSize(w, h, false); composer.setPixelRatio(px); composer.setSize(w, h); bloom.enabled = level < 2; cam.aspect = w / h; cam.updateProjectionMatrix();
    const tall = cam.aspect < 1; const hw = HALF * cam.aspect; const spots = tall ? TALL : WIDE; core.scale.setScalar(tall ? Math.min(0.62, hw * 0.105) : Math.min(1, hw / 13)); core.position.y = tall ? -0.4 : 0.2; figScale = tall ? Math.min(0.9, hw * 0.108) : Math.min(1.12, hw / 13); const s = h * px / (2 * Math.tan(FOV / 2 * Math.PI / 180)); parts.material.uniforms.uPx!.value = s; (swarm.material as T.ShaderMaterial).uniforms.uPx!.value = s;
    IDS.forEach((id, i) => { const [u, v] = spots[id]; const g = figs.get(id)!; const z = [0.6, -0.8, 0.2][i % 3]!; const k = (DIST - z) / DIST; g.home.set(u * hw * k, v * HALF * k, z); g.f.root.position.copy(g.home); g.f.root.scale.setScalar(figScale); bend(links.get(id)!, g.home, i % 2 ? 0.7 : -0.7); });
    placeSources();
  };
  const placeSources = () => { const n = beacons.size; [...beacons].forEach(([name, b], i) => { const a = Math.PI * (0.5 + (i + 0.5) / n * 2); const k = core.scale.x; b.position.set(Math.cos(a) * 5.1 * k, core.position.y - 3.5 * k + Math.sin(a) * 0.7 * k, Math.sin(a) * -2.4 * k); b.scale.setScalar(Math.max(0.55, k)); bend(links.get(`source:${name}`)!, b.position, 0.15); }); };

  const fly = (link: Link, back: boolean, at: number, tone: Tone, big: boolean, own: T.Color | null, done?: () => void) => { if (packets.length < MAX) packets.push({ link, back, at, ms: big ? 900 : 1100 + Math.random() * 500, size: big ? 0.75 : 0.28, color: tone === 'data' && own ? own : new T.Color(TONE[tone]), seed: Math.random() * 6.28, done }); };
  const arrive = (id: Node, amount: number, veto = false) => { if (id === 'market') { coreHeat = Math.min(1, coreHeat + amount * 0.5); return; } const g = figs.get(id as AgentId); if (g) { g.heat = Math.min(1, g.heat + amount); if (veto) g.veto = 1; } };
  const send = (list: Traffic[]) => {
    if (document.hidden) return; const now = performance.now();
    for (const x of list) {
      const a = links.get(x.from); const b = links.get(x.to);
      if (still) { for (const l of [a, b]) if (l) { l.heat = 1; l.hot.set(TONE[x.tone]); } continue; }
      if (x.kind === 'message') { // agent -> market -> agent, as an electric discharge
        const two = () => { arrive('market', 0.8); if (b) { b.zap = 1; b.hot.set(TONE[x.tone]); fly(b, false, performance.now(), x.tone, true, null, () => { arrive(x.to, 1, x.tone === 'warn'); }); } }; if (a) { a.zap = 1; a.hot.set(TONE[x.tone]); if (x.tone === 'warn') arrive(x.from, 0.5, true); fly(a, true, now, x.tone, true, null, two); } continue;
      }
      const link = a ?? b; if (!link) continue; const n = Math.min(x.n, CAP); const wait = a && x.from !== 'discovery' && !x.from.startsWith('source:') ? 900 : 0; // a result leaves after its input arrived
      for (let i = 0; i < n; i++) fly(link, !!a, now + wait + (i + Math.random() * 0.6) / n * SPREAD, 'data', false, a ? link.base : null, () => { arrive(x.to, 0.22); });
    }
  };

  // --- frame
  const mouse = new T.Vector2(); const look = new T.Vector2(); const move = (e: PointerEvent) => { if (e.pointerType === 'mouse') mouse.set(e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1); }; addEventListener('pointermove', move);
  const v = new T.Vector3(); const tmp = new T.Color(); let raf = 0; let last = performance.now(); let time = 0; let intro = 0; let slow = 0; let frames = 0; let used = 0;
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame); const raw = now - last; if ((still && raw < 200) || (level === 3 && raw < 45)) return; last = now; const dt = Math.min(raw, 100) / 1000; if (!still) time += dt; intro = still ? 1 : Math.min(1, intro + dt / 1.8); const ease = 1 - (1 - intro) ** 3; const cool = Math.exp(-dt * 1.6);
    look.lerp(mouse, 1 - Math.exp(-dt * 2.5)); const sway = still ? 0 : Math.sin(time * 0.22) * 0.13; const yaw = sway + (still ? 0 : look.x * 0.09); const pitch = (still ? 0 : Math.sin(time * 0.17) * 0.05 + look.y * 0.05); const dist = DIST + (1 - ease) * 16; cam.position.set(Math.sin(yaw) * dist, Math.sin(pitch) * dist, Math.cos(yaw) * Math.cos(pitch) * dist); cam.lookAt(0, 0, 0);
    coreHeat *= cool; uni.uHeat.value = coreHeat; uni.uT.value = time; uni.uA.value.lerp(mood.a, 0.03); uni.uB.value.lerp(mood.b, 0.03); orb.rotation.y = time * 0.12; cage.rotation.set(time * 0.07, -time * 0.1, 0); hoops[0]!.rotation.set(1.25, 0.2, time * 0.35); hoops[1]!.rotation.set(1.05, -0.35, -time * 0.28); hoops[2]!.rotation.set(1.42, 0.05, 0); fill.color.copy(uni.uA.value); fill.intensity = 70 + coreHeat * 90; stars.rotation.z = time * 0.006;
    for (const [id, g] of figs) { g.heat *= cool; g.veto *= Math.exp(-dt * 0.9); if (!still) g.t += dt * (0.7 + g.heat * 1.5); g.f.update(g); g.f.root.position.set(g.home.x, g.home.y + (still ? 0 : Math.sin(time * 0.8 + g.home.x) * 0.09), g.home.z); g.f.root.scale.setScalar(figScale * ease * (1 + g.heat * 0.08 + (focus === id ? 0.12 : 0))); }
    for (const b of beacons.values()) b.rotation.y = time * 1.2;
    for (const [id, l] of links) { l.heat *= still ? Math.exp(-dt * 0.6) : cool; l.zap *= Math.exp(-dt * 2.2); const on = focus === id ? 0.5 : 0; l.line.material.color.copy(l.base).lerp(l.hot, Math.min(1, l.zap + (still ? l.heat : 0))).multiplyScalar(0.2 + on + Math.min(1, l.heat) * 0.45 + l.zap * 0.5);
      l.arc.visible = l.zap > 0.06; if (l.arc.visible) { l.arc.material.opacity = l.zap * (0.6 + Math.random() * 0.4); l.arc.material.color.copy(l.hot).lerp(tmp.set('#ffffff'), 0.35); const p = l.arc.geometry.attributes.position as T.BufferAttribute; for (let i = 0; i < 34; i++) { l.curve.getPoint(i / 33, v); const j = i === 0 || i === 33 ? 0 : 0.42; p.setXYZ(i, v.x + (Math.random() - 0.5) * j, v.y + (Math.random() - 0.5) * j, v.z + (Math.random() - 0.5) * j); } p.needsUpdate = true; } }
    let k = 0; const done: Packet[] = [];
    packets = packets.filter((q) => { const t = (now - q.at) / q.ms; if (t < 0) return true; if (t >= 1) { done.push(q); return false; } q.link.heat = Math.min(1, q.link.heat + dt * 2);
      for (let i = 0; i < TRAIL; i++) { const e = Math.max(0, t - i * (q.size > 0.5 ? 0.02 : 0.011)); const s = e * e * (3 - 2 * e); q.link.curve.getPoint(q.back ? 1 - s : s, v); const f = (1 - i / TRAIL); const wob = Math.sin(s * 14 + q.seed) * 0.06; pos.set([v.x + wob, v.y + Math.cos(s * 14 + q.seed) * 0.06, v.z], k * 3); tmp.copy(q.color); if (i === 0) tmp.lerp(new T.Color('#ffffff'), 0.65); tmp.multiplyScalar(f * (t < 0.08 ? t / 0.08 : 1)); col.set([tmp.r, tmp.g, tmp.b], k * 3); siz[k] = q.size * (0.35 + 0.65 * f); k++; } return true; });
    done.forEach((q) => q.done?.()); pg.setDrawRange(0, k); for (const n of ['position', 'tint', 'size']) pg.attributes[n]!.needsUpdate = true;
    if (level < 2) composer.render(dt); else gl.render(scene, cam);
    const half = h / (2 * HALF); for (const [id, g] of figs) { v.copy(g.home).project(cam); place(id, (v.x + 1) / 2 * w, (1 - v.y) / 2 * h, 1.25 * figScale * half); } v.copy(core.position).project(cam); place('market', (v.x + 1) / 2 * w, (1 - v.y) / 2 * h, 2 * core.scale.x * half);
    // too slow for this computer: lower the resolution first, then drop the glow
    if (!still && ++frames > 8) { used += raw; if (++slow === 45) { if (used / slow > 30 && level < 3) { level++; layout(); } slow = 0; used = 0; } }
  };
  const ro = new ResizeObserver(() => { layout(); }); ro.observe(canvas); layout(); raf = requestAnimationFrame(frame); const hide = () => { if (document.hidden) packets = []; last = performance.now(); frames = slow = used = 0; }; document.addEventListener('visibilitychange', hide);

  return {
    send, calm: (on) => { still = on; if (on) packets = []; }, focus: (id) => { focus = id; },
    mood: (r) => { const [a, b] = /risk-on|bull|hot/i.test(r) ? ['#1fd6a0', '#1fb6d9'] : /risk-off|bear|cold/i.test(r) ? ['#ff6a5e', '#8b4dff'] : ['#1fb6d9', '#7a5cff']; mood.a.set(a!); mood.b.set(b!); },
    tokens: (rows) => { const n = rows.length; const orbit = new Float32Array(n * 4); const tint = new Float32Array(n * 3); const size = new Float32Array(n); rows.forEach((r, i) => { const q = hash(r.mint); const a = (r.alpha ?? 0) / 100; const rad = 4.5 - a * 1.7 + q() * 0.35; orbit.set([rad, q() * 6.283, (q() - 0.5) * 1.5, (0.1 + q() * 0.16) * (q() > 0.5 ? 1 : -1)], i * 4); const c = tmp.set(r.change5m === null ? '#8ea2c0' : r.change5m > 1 ? '#2fe09a' : r.change5m < -1 ? '#ff5f66' : '#6fc6dc'); tint.set([c.r, c.g, c.b], i * 3); size[i] = 0.13 + a * 0.3; }); const g = new T.BufferGeometry(); g.setAttribute('position', new T.BufferAttribute(new Float32Array(n * 3), 3)); g.setAttribute('orbit', new T.BufferAttribute(orbit, 4)); g.setAttribute('tint', new T.BufferAttribute(tint, 3)); g.setAttribute('size', new T.BufferAttribute(size, 1)); swarm.geometry.dispose(); swarm.geometry = g; swarm.visible = n > 0; },
    sources: (list) => { let fresh = false; for (const s of list) { let b = beacons.get(s.name); if (!b) { b = new T.Mesh(new T.OctahedronGeometry(0.2), new T.MeshStandardMaterial({ metalness: 0.3, roughness: 0.3, emissiveIntensity: 0.8 })); beacons.set(s.name, b); scene.add(b); mkLink(`source:${s.name}`, '#2a6f8a'); fresh = true; } const c = s.status === 'ok' ? '#2fc08a' : s.status === 'idle' ? '#7f8a9e' : s.status === 'degraded' ? '#e3a32b' : '#f0686c'; b.material.color.set(c); b.material.emissive.set(c); } if (fresh) placeSources(); },
    glow: (pct) => { bloom.strength = 0.6 * (pct / 100) ** 2; },
    dispose: () => { cancelAnimationFrame(raf); ro.disconnect(); removeEventListener('pointermove', move); document.removeEventListener('visibilitychange', hide); scene.traverse((o) => { const m = o as T.Mesh; m.geometry?.dispose(); for (const x of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) x.dispose(); }); composer.dispose(); bloom.dispose(); gl.dispose(); },
  };
}
