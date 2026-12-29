import * as T from 'three';
import type { AgentId } from '../../../shared/types.ts';

/** `t` runs faster while the agent is busy; `heat` is 0 to 1 and rises when data arrives; `veto` rises on a refusal. */
export interface Pose { t: number; heat: number; veto: number }
export interface Figure { root: T.Group; color: T.Color; update: (p: Pose) => void }

export const HUE: Record<AgentId, string> = { discovery: '#2fc4e4', alpha: '#a78bfa', creator: '#e57fd2', smart_money: '#7fe3f5', security: '#5b8cff', risk: '#d3dbea', entry: '#ffb05c', recovery: '#38d6a8', runner: '#ff7f66', learning: '#8f74ff', reporting: '#9cc0ff' };

const solid = (c: T.ColorRepresentation, glow = 0.35) => new T.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: glow, metalness: 0.55, roughness: 0.28 });
const light = (c: T.ColorRepresentation, opacity = 1) => new T.MeshBasicMaterial({ color: c, transparent: true, opacity, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide });
const wire = (c: T.ColorRepresentation, opacity = 0.8) => new T.LineBasicMaterial({ color: c, transparent: true, opacity, blending: T.AdditiveBlending, depthWrite: false });
const mesh = (g: T.BufferGeometry, m: T.Material, x = 0, y = 0, z = 0) => { const o = new T.Mesh(g, m); o.position.set(x, y, z); return o; };
const edges = (g: T.BufferGeometry, c: T.ColorRepresentation, o = 0.8) => new T.LineSegments(new T.EdgesGeometry(g, 20), wire(c, o));
const ring = (r: number, tube: number, m: T.Material, arc = Math.PI * 2) => mesh(new T.TorusGeometry(r, tube, 8, 64, arc), m);

type Build = (c: T.Color, root: T.Group) => (p: Pose) => void;
const BUILD: Record<AgentId, Build> = {
  // a radar with a turning sweep
  discovery: (c, g) => {
    const plate = new T.Group(); plate.rotation.x = -1.05; g.add(plate); for (const r of [0.35, 0.68, 1]) plate.add(ring(r, r === 1 ? 0.035 : 0.012, light(c, r === 1 ? 0.9 : 0.5)));
    plate.add(mesh(new T.CircleGeometry(1, 48), new T.MeshStandardMaterial({ color: '#0b2430', metalness: 0.4, roughness: 0.6, transparent: true, opacity: 0.75, side: T.DoubleSide })));
    const sweep = new T.Group(); for (let i = 0; i < 9; i++) { const s = mesh(new T.CircleGeometry(1, 6, -i * 0.12, 0.12), light(c, 0.55 * (1 - i / 9)), 0, 0, 0.02); sweep.add(s); } plate.add(sweep);
    const mast = mesh(new T.ConeGeometry(0.12, 0.5, 12), solid(c), 0, 0, 0.25); mast.rotation.x = Math.PI / 2; plate.add(mast); const ball = mesh(new T.SphereGeometry(0.1, 16, 12), light(c), 0, 0, 0.55); plate.add(ball);
    return ({ t, heat }) => { sweep.rotation.z = t * 1.5; plate.rotation.z = Math.sin(t * 0.3) * 0.2; ball.scale.setScalar(1 + heat); };
  },
  // a small network of neurons
  alpha: (c, g) => {
    const pts: T.Vector3[] = []; for (let i = 0; i < 20; i++) { const y = 1 - (i / 19) * 2; const r = Math.sqrt(1 - y * y); const a = i * 2.399; pts.push(new T.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).multiplyScalar(i % 4 === 0 ? 0.45 : 0.92)); }
    const seg: T.Vector3[] = []; pts.forEach((p, i) => { pts.map((q, j) => ({ q, j, d: p.distanceTo(q) })).filter((x) => x.j > i).sort((a, b) => a.d - b.d).slice(0, 3).forEach(({ q }) => { seg.push(p, q); }); });
    const net = new T.LineSegments(new T.BufferGeometry().setFromPoints(seg), wire(c, 0.5)); g.add(net); const cells = pts.map((p, i) => { const m = mesh(new T.SphereGeometry(i % 4 === 0 ? 0.13 : 0.075, 14, 10), solid(c, 0.8), p.x, p.y, p.z); g.add(m); return m; });
    return ({ t, heat }) => { g.rotation.y = t * 0.5; g.rotation.x = Math.sin(t * 0.35) * 0.3; cells.forEach((m, i) => { m.scale.setScalar(1 + (0.25 + heat) * Math.max(0, Math.sin(t * 3 - i * 0.8))); }); (net.material as T.LineBasicMaterial).opacity = 0.4 + heat * 0.6; };
  },
  // a strand of DNA: where a token comes from
  creator: (c, g) => {
    const strand = new T.Group(); g.add(strand); g.rotation.z = 0.35; const ball = new T.SphereGeometry(0.085, 12, 10); const a = solid(c, 0.7); const b = solid('#ffffff', 0.25); const bar = light(c, 0.45);
    for (let i = 0; i < 13; i++) { const y = -1.05 + i * 0.175; const w = i * 0.55; const x = Math.cos(w) * 0.5; const z = Math.sin(w) * 0.5; strand.add(mesh(ball, a, x, y, z), mesh(ball, b, -x, y, -z)); const r = mesh(new T.CylinderGeometry(0.018, 0.018, 1, 6), bar, 0, y, 0); r.rotation.set(0, -w, Math.PI / 2, 'YXZ'); strand.add(r); }
    return ({ t, heat }) => { strand.rotation.y = t * 0.9; a.emissiveIntensity = 0.6 + heat; };
  },
  // a cut diamond with coins in orbit
  smart_money: (c, g) => {
    const gem = new T.Group(); g.add(gem); const top = new T.CylinderGeometry(0.42, 0.78, 0.32, 8, 1); const low = new T.ConeGeometry(0.78, 0.9, 8, 1); const m = new T.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.3, metalness: 0.15, roughness: 0.05, transparent: true, opacity: 0.72, flatShading: true });
    const upper = new T.Group(); upper.position.y = 0.46; upper.add(new T.Mesh(top, m), edges(top, '#ffffff', 0.6)); const lower = new T.Group(); lower.rotation.x = Math.PI; lower.position.y = -0.15; lower.add(new T.Mesh(low, m), edges(low, '#ffffff', 0.45)); gem.add(upper, lower);
    const coins = [0, 1, 2].map(() => { const k = mesh(new T.CylinderGeometry(0.15, 0.15, 0.045, 20), solid('#ffce6b', 0.45)); g.add(k); return k; });
    return ({ t, heat }) => { gem.rotation.y = t * 0.7; m.emissiveIntensity = 0.25 + heat * 0.8; coins.forEach((k, i) => { const w = t * 1.1 + i * 2.094; k.position.set(Math.cos(w) * 1.12, Math.sin(w * 1) * 0.28, Math.sin(w) * 1.12); k.rotation.set(1.2, w * 2, 0); }); };
  },
  // a shield behind a turning barrier
  security: (c, g) => {
    const s = new T.Shape(); s.moveTo(0, 0.95); s.quadraticCurveTo(0.4, 0.72, 0.76, 0.68); s.quadraticCurveTo(0.84, -0.4, 0, -1); s.quadraticCurveTo(-0.84, -0.4, -0.76, 0.68); s.quadraticCurveTo(-0.4, 0.72, 0, 0.95);
    const geo = new T.ExtrudeGeometry(s, { depth: 0.16, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 3, curveSegments: 16 }).translate(0, 0, -0.08); const m = solid(c, 0.25); const shield = new T.Group(); shield.scale.setScalar(0.82); shield.add(new T.Mesh(geo, m), edges(geo, c, 0.9)); g.add(shield);
    const tick = new T.CatmullRomCurve3([new T.Vector3(-0.32, 0.02, 0.18), new T.Vector3(-0.08, -0.24, 0.18), new T.Vector3(0.36, 0.34, 0.18)], false, 'catmullrom', 0); const mark = light('#ffffff', 0.9); shield.add(new T.Mesh(new T.TubeGeometry(tick, 24, 0.055, 8), mark));
    const wall = [0, 1].map((i) => { const h = ring(1.08 + i * 0.12, 0.014, light(c, 0.7), Math.PI * 1.35); g.add(h); return h; }); const base = new T.Color(c); const red = new T.Color('#ffa73b');
    return ({ t, heat, veto }) => { shield.rotation.y = Math.sin(t * 0.7) * 0.55; wall[0]!.rotation.set(0.5, 0.2, t); wall[1]!.rotation.set(-0.4, 0.3, -t * 0.8); m.emissive.copy(base).lerp(red, veto); m.emissiveIntensity = 0.25 + heat * 0.25 + veto * 0.3; };
  },
  // scales that swing out when a trade is refused
  risk: (c, g) => {
    const m = solid(c, 0.18); g.add(mesh(new T.CylinderGeometry(0.045, 0.07, 1.6, 12), m, 0, -0.1), mesh(new T.CylinderGeometry(0.42, 0.5, 0.1, 28), m, 0, -0.92), mesh(new T.SphereGeometry(0.11, 16, 12), light(c), 0, 0.76)); const beam = new T.Group(); beam.position.y = 0.66; const rod = mesh(new T.CylinderGeometry(0.032, 0.032, 1.9, 8), m); rod.rotation.z = Math.PI / 2; beam.add(rod); g.add(beam);
    const pans = [-1, 1].map((k) => { const p = new T.Group(); p.position.x = k * 0.93; const bowl = mesh(new T.SphereGeometry(0.34, 24, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2.6), solid(c, 0.3), 0, -0.52); (bowl.material as T.Material).side = T.DoubleSide; p.add(bowl, new T.LineSegments(new T.BufferGeometry().setFromPoints([0, 2.1, 4.2].flatMap((a) => [new T.Vector3(), new T.Vector3(Math.cos(a) * 0.33, -0.55, Math.sin(a) * 0.33)])), wire(c, 0.7))); beam.add(p); return p; });
    return ({ t, veto }) => { const a = Math.sin(t * 1.1) * 0.13 + veto * 0.42; beam.rotation.z = a; pans.forEach((p) => { p.rotation.z = -a; }); g.rotation.y = Math.sin(t * 0.4) * 0.5; };
  },
  // a crosshair that locks on
  entry: (c, g) => {
    const outer = new T.Group(); outer.add(ring(0.95, 0.035, solid(c, 0.7))); for (let i = 0; i < 4; i++) { const k = mesh(new T.BoxGeometry(0.05, 0.36, 0.05), light(c, 0.9)); const a = i * Math.PI / 2; k.position.set(Math.cos(a) * 0.95, Math.sin(a) * 0.95, 0); k.rotation.z = a + Math.PI / 2; outer.add(k); }
    const inner = new T.Group(); for (let i = 0; i < 3; i++) { const r = ring(0.58, 0.03, light(c, 0.8), 1.5); r.rotation.z = i * 2.094; inner.add(r); } const dart = new T.Group(); dart.add(mesh(new T.OctahedronGeometry(0.19), solid('#ffffff', 0.6))); g.add(outer, inner, dart);
    return ({ t, heat }) => { g.rotation.y = Math.sin(t * 0.5) * 0.6; g.rotation.x = Math.cos(t * 0.4) * 0.25; outer.rotation.z = t * 0.35; inner.rotation.z = -t * 1.2; inner.scale.setScalar(1 + Math.sin(t * 2) * 0.08 - heat * 0.3); dart.rotation.y = t * 2; };
  },
  // a coin inside two returning arrows: the original money comes back
  recovery: (c, g) => {
    const loop = new T.Group(); const m = solid(c, 0.65); for (const k of [0, Math.PI]) { const p = new T.Group(); p.rotation.z = k; p.add(ring(0.88, 0.065, m, 2.45)); const tip = mesh(new T.ConeGeometry(0.19, 0.38, 16), m, Math.cos(2.55) * 0.88, Math.sin(2.55) * 0.88); tip.rotation.z = 2.55; p.add(tip); loop.add(p); }
    const coin = new T.Group(); const face = mesh(new T.CylinderGeometry(0.46, 0.46, 0.1, 40), solid('#ffce6b', 0.35)); face.rotation.x = Math.PI / 2; coin.add(face); for (const y of [0.15, 0, -0.15]) for (const z of [0.065, -0.065]) { const b = mesh(new T.BoxGeometry(0.38, 0.065, 0.02), light('#ffffff', 0.85), 0, y, z); b.rotation.z = y === 0 ? -0.18 : 0.18; coin.add(b); } g.add(loop, coin);
    return ({ t, heat }) => { loop.rotation.z = t * 0.9; loop.rotation.y = Math.sin(t * 0.5) * 0.45; coin.rotation.y = t * 1.2; coin.scale.setScalar(1 + heat * 0.25); };
  },
  // a rocket
  runner: (c, g) => {
    const ship = new T.Group(); ship.rotation.z = -0.5; g.add(ship); const body = new T.LatheGeometry([[0, 1], [0.12, 0.84], [0.25, 0.5], [0.3, 0.1], [0.27, -0.35], [0.18, -0.55], [0, -0.55]].map(([x, y]) => new T.Vector2(x, y)), 28); ship.add(new T.Mesh(body, solid('#e8ebf1', 0.12)), mesh(new T.ConeGeometry(0.19, 0.4, 24), solid(c, 0.6), 0, 0.86)); const port = ring(0.1, 0.03, solid(c, 0.9)); port.position.set(0, 0.3, 0.27); ship.add(port, mesh(new T.CircleGeometry(0.09, 20), light('#7fe3f5', 0.9), 0, 0.3, 0.285));
    const fin = new T.Shape(); fin.moveTo(0, 0.1); fin.lineTo(0.36, -0.34); fin.lineTo(0.3, -0.58); fin.lineTo(0, -0.38); const fg = new T.ExtrudeGeometry(fin, { depth: 0.04, bevelEnabled: false }); for (let i = 0; i < 3; i++) { const h = new T.Group(); h.rotation.y = i * 2.094; h.add(mesh(fg, solid(c, 0.5), 0.2, 0, -0.02)); ship.add(h); }
    const flame = mesh(new T.ConeGeometry(0.17, 0.8, 20), light('#ff9a4d', 0.85), 0, -0.95); flame.rotation.x = Math.PI; const core = mesh(new T.ConeGeometry(0.08, 0.5, 16), light('#ffffff', 0.9), 0, -0.8); core.rotation.x = Math.PI; ship.add(flame, core);
    return ({ t, heat }) => { ship.rotation.y = t * 0.8; ship.position.y = Math.sin(t * 1.3) * 0.1; const f = 0.55 + Math.sin(t * 17) * 0.12 + heat * 0.8; flame.scale.set(1, f, 1); flame.position.y = -0.55 - 0.4 * f; core.scale.y = f; core.position.y = -0.55 - 0.25 * f; };
  },
  // an atom
  learning: (c, g) => {
    const nucleus = new T.Group(); for (let i = 0; i < 7; i++) { const a = i * 2.4; nucleus.add(mesh(new T.SphereGeometry(0.15, 16, 12), solid(i % 2 ? c : '#ffffff', i % 2 ? 0.7 : 0.25), Math.cos(a) * 0.15, (i - 3) * 0.06, Math.sin(a) * 0.15)); } g.add(nucleus);
    const shells = [0, 1, 2].map((i) => { const h = new T.Group(); h.rotation.set(Math.PI / 2.3, 0, 0); const s = new T.Group(); s.rotation.z = i * Math.PI / 3; s.add(h); h.add(ring(1, 0.014, light(c, 0.75))); const e = mesh(new T.SphereGeometry(0.085, 14, 10), light('#ffffff')); h.add(e); g.add(s); return e; });
    return ({ t, heat }) => { nucleus.rotation.y = t * 1.2; nucleus.scale.setScalar(1 + Math.sin(t * 2) * 0.05 + heat * 0.4); g.rotation.y = t * 0.25; shells.forEach((e, i) => { const w = t * (1.8 + i * 0.35) + i * 2; e.position.set(Math.cos(w), Math.sin(w), 0); }); };
  },
  // pages that turn
  reporting: (c, g) => {
    g.rotation.set(0.12, -0.35, 0); const pages = [0, 1, 2, 3].map(() => { const p = new T.Group(); const q = new T.PlaneGeometry(0.95, 1.3).translate(0.475, 0, 0); p.add(new T.Mesh(q, new T.MeshStandardMaterial({ color: '#13233f', emissive: c, emissiveIntensity: 0.12, transparent: true, opacity: 0.85, side: T.DoubleSide, roughness: 0.4 })), new T.LineSegments(new T.EdgesGeometry(q), wire(c, 0.95)));
      const l: T.Vector3[] = []; for (let i = 0; i < 6; i++) l.push(new T.Vector3(0.14, 0.42 - i * 0.17, 0.004), new T.Vector3(i % 3 === 2 ? 0.52 : 0.8, 0.42 - i * 0.17, 0.004)); p.add(new T.LineSegments(new T.BufferGeometry().setFromPoints(l), wire(c, 0.7))); g.add(p); return p; }); g.add(mesh(new T.CylinderGeometry(0.03, 0.03, 1.34, 10), solid(c, 0.8)));
    return ({ t }) => { g.position.y = Math.sin(t * 0.9) * 0.06; pages.forEach((p, i) => { const k = ((t * 0.16 + i / 4) % 1 + 1) % 1; p.rotation.y = -Math.PI * (0.06 + 0.88 * (k * k * (3 - 2 * k))); }); };
  },
};

export function figure(id: AgentId): Figure { const root = new T.Group(); const inner = new T.Group(); root.add(inner); const color = new T.Color(HUE[id]); const update = BUILD[id](color, inner); return { root, color, update }; }
