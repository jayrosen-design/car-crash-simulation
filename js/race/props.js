/* The Race game's props: things in the street that cars knock over instead of crashing into.
 *
 * Street lights and signal posts break off their bases and topple away from the car; cones, bins,
 * newspaper boxes, hydrants, benches, crates and barrels fly, tumble and roll. Each prop is a box
 * (its kind's half sizes, centre hy above its base) and a rigid body: position, velocity,
 * orientation (quaternion) and angular velocity, under gravity, at 120 Hz. Its corners meet the
 * ground (hills and ramps, level.groundAt) and the buildings, barriers and trees with impulses
 * (restitution, friction). Props meet each other, and land on cars, as boxes (boxBox): a toppled
 * street light comes to rest across a roof, crates stack. A prop at rest goes to sleep and costs
 * nothing until something hits it or what it lies on moves.
 *
 * A car hitting a prop: the two exchange momentum along the contact normal (the prop also gets a
 * kick upward and a spin), so a cone flies off at about the car's speed and a 140 kg street light
 * takes a few km/h off a 2 t car. No crash; step() reports the hits (for sound, sparks, boost, and
 * the change of speed, for damage).
 *
 * DOM-free: global RaceProps in the browser, module.exports in Node.
 */
const RaceProps = (() => {
  'use strict';
  const G = 9.81, DT = 1 / 120, CELL = 6;
  // half sizes (m) of each kind's collision box, mass (kg), restitution and friction on the ground
  const TYPES = {
    lamp: { hx: 0.14, hy: 4.0, hz: 0.14, m: 140, e: 0.05, mu: 0.6, pole: true, metal: true },
    signal: { hx: 0.15, hy: 3.0, hz: 0.15, m: 110, e: 0.05, mu: 0.6, pole: true, metal: true },
    // a street tree (Race): snaps at its base and falls like a pole; its box is wider than the trunk
    // so the crown doesn't sink far into the ground once it lies there
    tree: { hx: 0.8, hy: 2.8, hz: 0.8, m: 180, e: 0.05, mu: 0.8, pole: true },
    cone: { hx: 0.21, hy: 0.36, hz: 0.21, m: 4, e: 0.35, mu: 0.7 },
    bin: { hx: 0.3, hy: 0.5, hz: 0.3, m: 28, e: 0.3, mu: 0.5, metal: true },
    newsbox: { hx: 0.26, hy: 0.55, hz: 0.24, m: 35, e: 0.25, mu: 0.5, metal: true },
    hydrant: { hx: 0.2, hy: 0.4, hz: 0.2, m: 90, e: 0.2, mu: 0.6, metal: true },
    bench: { hx: 0.9, hy: 0.42, hz: 0.3, m: 45, e: 0.25, mu: 0.6 },
    crate: { hx: 0.4, hy: 0.4, hz: 0.4, m: 16, e: 0.3, mu: 0.6 },
    barrel: { hx: 0.3, hy: 0.45, hz: 0.3, m: 24, e: 0.35, mu: 0.4, metal: true },
  };
  const CORNERS = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) CORNERS.push([a, b, c]);

  // ---------------------------------------------------------------- small vector and quaternion maths
  // rotate v by the unit quaternion q = [x, y, z, w] into out
  function rot(q, v, out) {
    const [x, y, z, w] = q, [vx, vy, vz] = v;
    const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
    out[0] = vx + w * tx + y * tz - z * ty; out[1] = vy + w * ty + z * tx - x * tz; out[2] = vz + w * tz + x * ty - y * tx;
    return out;
  }
  const conj = (q) => [-q[0], -q[1], -q[2], q[3]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  // ---------------------------------------------------------------- two boxes
  // a box: { p (its centre), h (half sizes), A (its three axes in the world) }
  const box = (p, q, h) => ({ p, h, A: [rot(q, [1, 0, 0], [0, 0, 0]), rot(q, [0, 1, 0], [0, 0, 0]), rot(q, [0, 0, 1], [0, 0, 0])] });
  const reachOf = (b, n) => b.h[0] * Math.abs(dot(b.A[0], n)) + b.h[1] * Math.abs(dot(b.A[1], n)) + b.h[2] * Math.abs(dot(b.A[2], n));
  /* where two boxes overlap: { n (the way of least overlap, from a to b), pts: [[x, y, z, depth]] },
   * null when they're apart. The separating axes are the six face normals and the nine edge pairs;
   * for a face, the other box's facing side is clipped to it, for two edges it's the point between. */
  function boxBox(a, b) {
    const d = [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]];
    let best = Infinity, n = null, kind = 0, ei = 0, ej = 0;
    const axis = (L, k, i, j) => {
      const s = dot(d, L), pen = reachOf(a, L) + reachOf(b, L) - Math.abs(s);
      if (pen <= 0) return false;
      if (k === 2 ? pen < 0.9 * best - 0.005 : pen < best) { best = pen; n = s < 0 ? [-L[0], -L[1], -L[2]] : L; kind = k; ei = i; ej = j; }
      return true;
    };
    for (let i = 0; i < 3; i++) if (!axis(a.A[i], 0, i, 0)) return null;
    for (let i = 0; i < 3; i++) if (!axis(b.A[i], 1, i, 0)) return null;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const L = cross(a.A[i], b.A[j]), l = Math.hypot(L[0], L[1], L[2]);
      if (l > 0.05 && !axis([L[0] / l, L[1] / l, L[2] / l], 2, i, j)) return null;
    }
    if (kind === 2) {   // the nearest points of the two edges
      const on = (B, skip, s) => { const p = B.p.slice(); for (let k = 0; k < 3; k++) if (k !== skip) { const c = s * Math.sign(dot(B.A[k], n) || 1) * B.h[k]; for (let m = 0; m < 3; m++) p[m] += c * B.A[k][m]; } return p; };
      const pa = on(a, ei, 1), pb = on(b, ej, -1), u = a.A[ei], w = b.A[ej], r = [pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]];
      const uw = dot(u, w), k = 1 - uw * uw, s = (uw * dot(w, r) - dot(u, r)) / k, t = (dot(w, r) - uw * dot(u, r)) / k;
      return { n, pts: [[0, 1, 2].map(m => (pa[m] + s * u[m] + pb[m] + t * w[m]) / 2).concat(best)] };
    }
    const R = kind ? b : a, I = kind ? a : b, f = kind ? [-n[0], -n[1], -n[2]] : n;   // f: out of the reference face
    let k = 0;
    for (let i = 1; i < 3; i++) if (Math.abs(dot(I.A[i], f)) > Math.abs(dot(I.A[k], f))) k = i;
    const s = -Math.sign(dot(I.A[k], f)) * I.h[k], k1 = (k + 1) % 3, k2 = (k + 2) % 3;
    let poly = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([u, w]) => [0, 1, 2].map(m => I.p[m] + s * I.A[k][m] + u * I.h[k1] * I.A[k1][m] + w * I.h[k2] * I.A[k2][m]));
    for (let i = 0; i < 3 && poly.length; i++) if (i !== ei) for (const sg of [1, -1]) {
      const c = sg * dot(R.p, R.A[i]) + R.h[i], out = [], at = (p) => sg * dot(p, R.A[i]) - c;
      for (let j = 0; j < poly.length; j++) {
        const p = poly[j], q = poly[(j + 1) % poly.length], dp = at(p), dq = at(q);
        if (dp <= 0) out.push(p);
        if (dp * dq < 0) out.push([0, 1, 2].map(m => p[m] + (q[m] - p[m]) * dp / (dp - dq)));
      }
      poly = out;
    }
    const face = dot(R.p, f) + R.h[ei], pts = [];
    for (const p of poly) { const depth = face - dot(p, f); if (depth > 0) pts.push([p[0], p[1], p[2], depth]); }
    return pts.length ? { n, pts } : null;
  }

  /* a car as boxes, for the props that land on it: the cabin and what's before and behind it, from
   * the outline of its top (a van, a bus or anything without one: a single box) */
  const shapes = new Map();
  function shapeOf(b) {
    const s = b.car.spec, prof = s.profile || s.profileTop, top = b.top || s.height || 1.5, lo = s.bodyLo === undefined ? 0.12 : s.bodyLo;
    if (!prof) return [{ x0: s.xMin, x1: s.xMin + s.length, lo, hi: top }];
    if (shapes.has(s)) return shapes.get(s);
    const roof = Math.max(...prof.map(p => p[1])), cab = prof.filter(p => p[1] > roof - 0.2), u0 = cab[0][0], u1 = cab[cab.length - 1][0], out = [{ x0: s.xMin + u0, x1: s.xMin + u1, lo, hi: roof }];
    for (const [a, z] of [[0, u0], [u1, s.length]]) {
      const h = prof.filter(p => p[0] >= a && p[0] <= z).map(p => p[1]).sort((x, y) => x - y);
      if (z - a > 0.3 && h.length) out.push({ x0: s.xMin + a, x1: s.xMin + z, lo, hi: h[h.length >> 1] });
    }
    shapes.set(s, out);
    return out;
  }

  function create(level, opts = {}) {
    const list = [];
    const grid = new Map(), key = (i, j) => i * 100003 + j;
    const cellOf = (pr) => key(Math.floor(pr.p[0] / CELL), Math.floor(pr.p[2] / CELL));
    function file(pr) {
      const k = cellOf(pr);
      if (k === pr.cell) return;
      if (pr.cell !== undefined) { const a = grid.get(pr.cell); a.splice(a.indexOf(pr), 1); }
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(pr); pr.cell = k;
    }
    const G0 = {};
    for (const o of level.props || []) {
      const T = TYPES[o.type];
      if (!T) continue;
      const base = level.groundAt ? level.groundAt(o.x, o.z, G0).h : 0, a = -o.h / 2;
      // inverse inertia of a box about its own axes
      const I = [3 / (T.m * (T.hy * T.hy + T.hz * T.hz)), 3 / (T.m * (T.hx * T.hx + T.hz * T.hz)), 3 / (T.m * (T.hx * T.hx + T.hy * T.hy))];
      const pr = { id: list.length, type: o.type, T, Iinv: I, p: [o.x, base + o.y + T.hy, o.z], q: [0, Math.sin(a), 0, Math.cos(a)], v: [0, 0, 0], w: [0, 0, 0],
        awake: false, still: 0, awakeT: 0, moved: false, dirty: true, hit: 0, cell: undefined, h: [T.hx, T.hy, T.hz], rad: Math.hypot(T.hx, T.hy, T.hz), ground: [], held: null, on: null };
      pr.p0 = pr.p.slice(); pr.q0 = pr.q.slice();
      list.push(pr);
      file(pr);
    }
    function near(x, z, r, out) {
      out.length = 0;
      for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++) for (let j = Math.floor((z - r) / CELL); j <= Math.floor((z + r) / CELL); j++) {
        const a = grid.get(key(i, j));
        if (a) for (const pr of a) out.push(pr);
      }
      return out;
    }
    // inverse inertia (world) applied to a vector
    const T1 = [0, 0, 0], T2 = [0, 0, 0];
    function invI(pr, v) {
      const qc = conj(pr.q);
      rot(qc, v, T1);
      T1[0] *= pr.Iinv[0]; T1[1] *= pr.Iinv[1]; T1[2] *= pr.Iinv[2];
      return rot(pr.q, T1, [0, 0, 0]);
    }
    // an impulse J (world vector) at offset r from the centre
    function impulse(pr, r, J) {
      const im = 1 / pr.T.m;
      pr.v[0] += J[0] * im; pr.v[1] += J[1] * im; pr.v[2] += J[2] * im;
      const dw = invI(pr, cross(r, J));
      pr.w[0] += dw[0]; pr.w[1] += dw[1]; pr.w[2] += dw[2];
    }
    function wake(pr) {
      pr.moved = true;
      if (pr.awake) return;
      pr.awake = true; pr.still = 0; pr.awakeT = 0; pr.on = null;
      // and what lies on it
      const B = box(pr.p, pr.q, [pr.h[0] + 0.03, pr.h[1] + 0.03, pr.h[2] + 0.03]);
      for (const o of near(pr.p[0], pr.p[2], pr.rad + RMAX, [])) if (!o.awake && !fixed(o) && apart2(pr, o) < (pr.rad + o.rad + 0.05) ** 2) {
        const c = boxBox(B, box(o.p, o.q, o.h));
        if (c && c.n[1] > 0.5) wake(o);
      }
    }
    const RMAX = list.reduce((m, pr) => Math.max(m, pr.rad), 0);
    const apart2 = (a, b) => (a.p[0] - b.p[0]) ** 2 + (a.p[1] - b.p[1]) ** 2 + (a.p[2] - b.p[2]) ** 2;
    // a street light, signal or tree still on its base: only a car breaks it off
    const fixed = (pr) => pr.T.pole && !pr.awake && pr.hit === 0;

    // ---------------------------------------------------------------- one step of the awake props
    const R = [0, 0, 0], GA = {}, NB = [];
    function integrate(pr, dt) {
      const T = pr.T, v = pr.v, w = pr.w;
      v[1] -= G * dt;
      pr.p[0] += v[0] * dt; pr.p[1] += v[1] * dt; pr.p[2] += v[2] * dt;
      // q += 1/2 (w, 0) q dt
      const [qx, qy, qz, qw] = pr.q, h = dt / 2;
      pr.q[0] = qx + h * (w[0] * qw + w[1] * qz - w[2] * qy);
      pr.q[1] = qy + h * (w[1] * qw + w[2] * qx - w[0] * qz);
      pr.q[2] = qz + h * (w[2] * qw + w[0] * qy - w[1] * qx);
      pr.q[3] = qw - h * (w[0] * qx + w[1] * qy + w[2] * qz);
      const n = Math.hypot(pr.q[0], pr.q[1], pr.q[2], pr.q[3]);
      pr.q[0] /= n; pr.q[1] /= n; pr.q[2] /= n; pr.q[3] /= n;
      // the ground: each corner on it is a contact (contacts()); the deepest pushes the prop out
      let deepest = 0;
      pr.ground.length = 0;
      for (const c of CORNERS) {
        rot(pr.q, [c[0] * T.hx, c[1] * T.hy, c[2] * T.hz], R);
        const px = pr.p[0] + R[0], py = pr.p[1] + R[1], pz = pr.p[2] + R[2];
        const g = level.groundAt ? level.groundAt(px, pz, GA) : { h: 0, gx: 0, gz: 0 };
        const depth = g.h - py;
        if (depth <= -0.002) continue;
        deepest = Math.max(deepest, depth);
        const nl = Math.hypot(g.gx, 1, g.gz);
        pr.ground.push({ n: [-g.gx / nl, 1 / nl, -g.gz / nl], pts: [[px, py, pz]] });
      }
      const onGround = pr.ground.length > 0;
      if (deepest > 0) pr.p[1] += deepest * 0.8;
      // buildings, barriers and trees: corners pushed out sideways, the velocity into them reflected
      if (level.collidersNear) {
        const base = level.terrain ? level.terrain(pr.p[0], pr.p[2]) : 0;
        for (const o of level.collidersNear(pr.p[0], pr.p[2], T.hy + 1)) {
          for (const c of CORNERS) {
            rot(pr.q, [c[0] * T.hx, c[1] * T.hy, c[2] * T.hz], R);
            const px = pr.p[0] + R[0], py = pr.p[1] + R[1], pz = pr.p[2] + R[2];
            if (py - base > o.height) continue;
            let nx = 0, nz = 0, pen = 0;
            if (o.box) {
              const oc = Math.cos(o.angle), os = Math.sin(o.angle), dx = px - o.x, dz = pz - o.z, u = dx * oc + dz * os, ww = -dx * os + dz * oc;
              const pu = o.hx - Math.abs(u), pw = o.hz - Math.abs(ww);
              if (pu <= 0 || pw <= 0) continue;
              if (pu < pw) { pen = pu; nx = oc * Math.sign(u); nz = os * Math.sign(u); } else { pen = pw; nx = -os * Math.sign(ww); nz = oc * Math.sign(ww); }
            } else {
              const dx = px - o.x, dz = pz - o.z, d = Math.hypot(dx, dz);
              if (d >= o.r || d < 1e-6) continue;
              pen = o.r - d; nx = dx / d; nz = dz / d;
            }
            pr.p[0] += nx * pen; pr.p[2] += nz * pen;
            const vn = v[0] * nx + v[2] * nz;
            if (vn < 0) { v[0] -= 1.3 * vn * nx; v[2] -= 1.3 * vn * nz; w[0] *= 0.8; w[1] *= 0.8; w[2] *= 0.8; }
          }
        }
      }
      // air and rolling drag; asleep once it has stayed still for half a second on the ground
      // (held: lying on another prop or a car that stands still)
      const rests = onGround || pr.held;
      const da = Math.exp(-(onGround ? 4 : 0.05) * dt), wa = Math.exp(-(rests ? 4 : 0.3) * dt);
      if (onGround) { v[0] *= da; v[2] *= da; }
      w[0] *= wa; w[1] *= wa; w[2] *= wa;
      // (or after 8 s awake, crawling: settling against a wall it can jitter for ever)
      pr.awakeT += dt;
      const speed = Math.hypot(v[0], v[1], v[2]);
      if (rests && speed < 0.15 && Math.hypot(w[0], w[1], w[2]) < 0.3) pr.still += dt;
      else pr.still = 0;
      if (pr.still > 0.5 || (pr.awakeT > 8 && speed < 0.6 && rests)) {
        pr.awake = false; v[0] = v[1] = v[2] = w[0] = w[1] = w[2] = 0;
        if (pr.held && pr.held.car) { const c = pr.held.car; pr.on = { b: pr.held, x: c.x, y: c.y || 0, z: c.z, h: c.h }; }
      }
      pr.dirty = true;
      file(pr);
    }

    // ---------------------------------------------------------------- props on props and on cars
    // a car's boxes in the world: standing on the ground's slope, or a wreck's own (b.boxed)
    function solidsOf(b) {
      if (b.boxed) return [Object.assign(box(b.boxed.p, b.boxed.q, b.boxed.h), { v: b.boxed.v, w: b.boxed.w })];
      const c = b.car, s = c.spec, a = -c.h / 2, p = (c.gPitch || 0) / 2, r = (c.gRoll || 0) / 2, w = [0, -(c.yaw || 0), 0];
      const q = mul([0, Math.sin(a), 0, Math.cos(a)], mul([0, 0, Math.sin(p), Math.cos(p)], [Math.sin(r), 0, 0, Math.cos(r)]));
      return shapeOf(b).map(S => {
        const o = rot(q, [(S.x0 + S.x1) / 2 - c.cgX, (S.lo + S.hi) / 2, 0], [0, 0, 0]);
        return Object.assign(box([c.x + o[0], (c.y || 0) + o[1], c.z + o[2]], q, [(S.x1 - S.x0) / 2, (S.hi - S.lo) / 2, s.width / 2]), { v: [c.vx, 0, c.vz], w, c: [c.x, c.y || 0, c.z] });
      });
    }
    const mul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
    // is the prop on top of the car (landing on it, not driven into)?
    const onTop = (b, pr) => { const B = box(pr.p, pr.q, pr.h); return solidsOf(b).some(S => { const c = boxBox(S, B); return c && c.n[1] > 0.6; }); };
    // a point's velocity on a prop, or on a car's box (nothing: the ground)
    const velAt = (o, x) => { if (!o) return [0, 0, 0]; const c = o.c || o.p, w = cross(o.w, [x[0] - c[0], x[1] - c[1], x[2] - c[2]]); return [o.v[0] + w[0], o.v[1] + w[1], o.v[2] + w[2]]; };
    const free = (o) => !!o && !!o.T && o.awake;   // moved by a contact (a sleeping prop, a car and the ground aren't)
    // the contacts of this step, worked out together (a few rounds of impulses, each point's total
    // never pulling) so that what lies on something light on the ground doesn't push it in
    const C = [];
    function touch(a, b, m, e) {   // a, b: a prop, a car's box or null (the ground); m: boxBox's answer, a to b
      for (const x of m.pts) {
        const va = velAt(a, x), vb = velAt(b, x), n = m.n, rv = [vb[0] - va[0], vb[1] - va[1], vb[2] - va[2]], vn = dot(rv, n);
        const t = [rv[0] - vn * n[0], rv[1] - vn * n[1], rv[2] - vn * n[2]], l = Math.hypot(t[0], t[1], t[2]);
        const t1 = l > 1e-4 ? [t[0] / l, t[1] / l, t[2] / l] : (() => { const k = Math.abs(n[1]) < 0.9 ? cross(n, [0, 1, 0]) : cross(n, [1, 0, 0]), kl = Math.hypot(k[0], k[1], k[2]); return [k[0] / kl, k[1] / kl, k[2] / kl]; })();
        const c = { a, b, x, mu: Math.min(a && a.T ? a.T.mu : 1, b && b.T ? b.T.mu : 1, (a && !a.T) ? 0.5 : 1), want: vn < -1 ? -e * vn : 0, dirs: [n, t1, cross(n, t1)], k: [], J: [0, 0, 0] };
        for (const u of c.dirs) {
          let k = 0;
          for (const o of [a, b]) if (free(o)) { const r = [x[0] - o.p[0], x[1] - o.p[1], x[2] - o.p[2]]; k += 1 / o.T.m + dot(u, cross(invI(o, cross(r, u)), r)); }
          c.k.push(k);
        }
        if (c.k[0] > 0) C.push(c);
      }
    }
    function solve() {
      for (let it = 0; it < 8; it++) for (const c of C) for (let i = 0; i < 3; i++) {
        const u = c.dirs[i], va = velAt(c.a, c.x), vb = velAt(c.b, c.x), vu = (vb[0] - va[0]) * u[0] + (vb[1] - va[1]) * u[1] + (vb[2] - va[2]) * u[2];
        const old = c.J[i], lim = c.mu * c.J[0];
        c.J[i] = i === 0 ? Math.max(0, old + (c.want - vu) / c.k[0]) : Math.max(-lim, Math.min(lim, old - vu / c.k[i]));
        const dJ = c.J[i] - old;
        for (const [o, s] of [[c.a, -1], [c.b, 1]]) if (free(o)) impulse(o, [c.x[0] - o.p[0], c.x[1] - o.p[1], c.x[2] - o.p[2]], [s * dJ * u[0], s * dJ * u[1], s * dJ * u[2]]);
      }
    }
    function contacts(bodies) {
      C.length = 0;
      const awake = list.filter(pr => pr.awake);
      if (!awake.length) return;
      const boxes = new Map(), boxOf = (pr) => { let B = boxes.get(pr); if (!B) boxes.set(pr, B = box(pr.p, pr.q, pr.h)); return B; };
      const push = [];
      for (const pr of awake) pr.held = null;
      for (const pr of awake) {
        for (const g of pr.ground) touch(null, pr, g, pr.T.e);
        for (const o of near(pr.p[0], pr.p[2], pr.rad + RMAX, NB)) {
          if (o === pr || (o.awake && awake.includes(o) && o.id < pr.id) || apart2(pr, o) > (pr.rad + o.rad) ** 2) continue;
          const m = boxBox(boxOf(pr), boxOf(o));
          if (!m) continue;
          // a sleeping prop is woken by a hard knock; under a gentle touch only this one moves
          if (!o.awake && !fixed(o) && m.pts.some(x => { const v = velAt(pr, x); return dot(v, m.n) > 1; })) wake(o);
          touch(pr, o, m, Math.min(pr.T.e, o.T.e)); push.push([pr, o, m]);
          if (m.n[1] < -0.5) pr.held = o; else if (m.n[1] > 0.5 && o.awake) o.held = pr;
        }
        for (const b of bodies) {
          if (b.frozen) continue;
          const c = b.car, reach = (b.reach || 4) + pr.rad;
          if ((c.x - pr.p[0]) ** 2 + (c.z - pr.p[2]) ** 2 > reach * reach) continue;
          for (const S of solidsOf(b)) {
            const m = boxBox(S, boxOf(pr));
            if (!m || m.n[1] < 0.6) continue;   // (from the side: vsCar)
            touch(S, pr, m, 0.1); push.push([S, pr, m]);
            if (Math.hypot(S.v[0], S.v[1], S.v[2]) < 0.1) pr.held = b;
          }
        }
      }
      if (!C.length) return;
      solve();
      // what still overlaps is moved apart, a few centimetres a step; what stands on the ground stays
      for (const [a, b, m] of push) {
        const d = Math.min(0.05, 0.4 * Math.max(0, Math.max(...m.pts.map(x => x[3])) - 0.004));
        if (d === 0) continue;
        const w = [a, b].map((o, i) => !free(o) ? 0 : o.ground.length && (i ? -m.n[1] : m.n[1]) > 0.5 ? 1e-6 : 1 / o.T.m), s = w[0] + w[1];
        if (!(s > 0)) continue;
        for (let i = 0; i < 3; i++) { if (w[0]) a.p[i] -= m.n[i] * d * w[0] / s; if (w[1]) b.p[i] += m.n[i] * d * w[1] / s; }
      }
    }
    // a prop asleep on a car wakes once the car moves (or is gone)
    function riders(bodies) {
      for (const pr of list) if (pr.on && !pr.awake) {
        const o = pr.on, c = o.b.car;
        if (o.b.frozen || !bodies.includes(o.b) || Math.hypot(c.x - o.x, (c.y || 0) - o.y, c.z - o.z) > 0.01 || Math.abs(c.h - o.h) > 0.005) wake(pr);
      }
    }

    // ---------------------------------------------------------------- cars hitting props
    const CB = {}, CANDS = [];
    // the car's box in the ground plane (as world.js)
    function carBox(c) {
      const s = c.spec, ch = Math.cos(c.h), sh = Math.sin(c.h), off = s.xMin + s.length / 2 - c.cgX;
      CB.x = c.x + ch * off; CB.z = c.z + sh * off; CB.ux = ch; CB.uz = sh; CB.hx = s.length / 2; CB.hz = s.width / 2;
      return CB;
    }
    // the prop's extent along a horizontal unit vector (u, w): its box projected
    function extent(pr, ux, uz) {
      let e = 0;
      for (const [ax, h] of [[[1, 0, 0], pr.T.hx], [[0, 1, 0], pr.T.hy], [[0, 0, 1], pr.T.hz]]) { rot(pr.q, ax, R); e += h * Math.abs(R[0] * ux + R[2] * uz); }
      return e;
    }
    // which of the prop's axes lies flattest (its long way on the ground, for a toppled pole)
    function mainAxis(pr) {
      let best = -1, bx = 1, bz = 0;
      for (const [ax, h] of [[[1, 0, 0], pr.T.hx], [[0, 1, 0], pr.T.hy], [[0, 0, 1], pr.T.hz]]) {
        rot(pr.q, ax, R);
        const l = Math.hypot(R[0], R[2]) * h;
        if (l > best) { best = l; const n = Math.hypot(R[0], R[2]) || 1; bx = R[0] / n; bz = R[2] / n; }
      }
      return [bx, bz];
    }
    function vsCar(b, pr, hits) {
      const c = b.car, A = carBox(c), T = pr.T;
      // heights: the car's body from a little off the ground to 1.5 m up (a rig's own band: rigs.js)
      const ey = extent3y(pr), lo = c.spec.bodyLo === undefined ? 0.12 : c.spec.bodyLo, hi = c.spec.bodyHi === undefined ? 1.5 : c.spec.bodyHi;
      if (pr.p[1] - ey > c.y + hi || pr.p[1] + ey < c.y + lo) return;
      const [mx, mz] = mainAxis(pr);
      const axes = [[A.ux, A.uz], [-A.uz, A.ux], [mx, mz], [-mz, mx]], dx = pr.p[0] - A.x, dz = pr.p[2] - A.z;
      let best = Infinity, nx = 0, nz = 0;
      for (const [ux, uz] of axes) {
        const ra = A.hx * Math.abs(A.ux * ux + A.uz * uz) + A.hz * Math.abs(-A.uz * ux + A.ux * uz), rb = extent(pr, ux, uz);
        const d = dx * ux + dz * uz, pen = ra + rb - Math.abs(d);
        if (pen <= 0) return;
        if (pen < best) { best = pen; const sg = d < 0 ? -1 : 1; nx = ux * sg; nz = uz * sg; }   // from the car toward the prop
      }
      if (pr.p[1] > c.y + lo && onTop(b, pr)) { wake(pr); return; }
      const vrel = (c.vx - pr.v[0]) * nx + (c.vz - pr.v[2]) * nz;
      pr.p[0] += nx * (best + 0.01); pr.p[2] += nz * (best + 0.01);
      wake(pr);
      if (vrel <= 0.3) return;
      // hits are never quite central: it goes off to the side it was struck on (else the car would
      // keep catching it and pushing it up the street)
      {
        const off = -dx * A.uz + dz * A.ux, side = Math.abs(off) > 0.05 ? Math.sign(off) : (pr.id % 2 ? 1 : -1);
        const fwd = Math.abs(nx * A.ux + nz * A.uz);
        nx += side * -A.uz * 0.6 * fwd; nz += side * A.ux * 0.6 * fwd;
        const n = Math.hypot(nx, nz); nx /= n; nz /= n;
      }
      const M = b.kinematic ? Infinity : c.m, m = T.m;
      let J;
      if (T.pole && pr.hit === 0) {
        // a street light, signal or tree breaks off its base and topples away from the car
        const vb = 0.45 * vrel;
        pr.v[0] += nx * vb; pr.v[2] += nz * vb; pr.v[1] += 1.2;
        const ax = cross([0, 1, 0], [nx, 0, nz]), sp = Math.min(5, 0.28 * vrel / (T.hy / 4));
        pr.w[0] += ax[0] * sp; pr.w[1] += ax[1] * sp; pr.w[2] += ax[2] * sp;
        J = m * vb * 1.6;
      } else {
        J = (1 + 0.4) * vrel / (1 / M + 1 / m);
        // struck at bumper height on the near side: a push, a kick upward and a tumble
        const r = [-nx * Math.min(T.hx, T.hz), Math.max(-T.hy, Math.min(T.hy, c.y + 0.5 - pr.p[1])), -nz * Math.min(T.hx, T.hz)];
        impulse(pr, r, [nx * J, 0, nz * J]);
        pr.v[1] += Math.min(6, 0.3 * J / m);
        pr.w[1] += (pr.id % 2 ? 1 : -1) * Math.min(8, 0.15 * J / m);
      }
      limit(pr);
      pr.hit++; pr.awakeT = 0;
      if (M !== Infinity) c.applyImpulse(pr.p[0] - nx * extent(pr, nx, nz), pr.p[2] - nz * extent(pr, nx, nz), -nx * J, -nz * J);
      hits.push({ prop: pr, body: b, type: pr.type, x: pr.p[0], y: pr.p[1], z: pr.p[2], vrel, dv: M === Infinity ? 0 : J / M, first: pr.hit === 1 });
    }
    // no prop faster than 35 m/s or spinning faster than 12 rad/s (6 for the poles)
    function limit(pr) {
      const s = Math.hypot(pr.v[0], pr.v[1], pr.v[2]), wmax = pr.T.pole ? 6 : 12, ws = Math.hypot(pr.w[0], pr.w[1], pr.w[2]);
      if (s > 35) for (let i = 0; i < 3; i++) pr.v[i] *= 35 / s;
      if (ws > wmax) for (let i = 0; i < 3; i++) pr.w[i] *= wmax / ws;
    }
    function extent3y(pr) {
      let e = 0;
      for (const [ax, h] of [[[1, 0, 0], pr.T.hx], [[0, 1, 0], pr.T.hy], [[0, 0, 1], pr.T.hz]]) { rot(pr.q, ax, R); e += h * Math.abs(R[1]); }
      return e;
    }

    /* advance by dt (the world steps: whole 1/120 s steps are taken); bodies: the world's cars.
     * -> hits this call: [{ prop, body, type, x, y, z, vrel, dv (the car's change of speed), first }] */
    let acc = 0;
    function step(dt, bodies) {
      const hits = [];
      acc += dt;
      while (acc >= DT) {
        acc -= DT;
        riders(bodies);
        for (const b of bodies) {
          if (b.frozen) continue;
          const c = b.car;
          if (Math.abs(c.vx) + Math.abs(c.vz) < 0.3) continue;
          for (const pr of near(c.x, c.z, b.reach > 3 ? b.reach + 1 : 4, CANDS)) vsCar(b, pr, hits);   // a bus reaches further
        }
        for (const pr of list) if (pr.awake) integrate(pr, DT);
        contacts(bodies);
      }
      return hits;
    }
    // every prop back where it started (the Destruction mode's retry)
    function reset() {
      acc = 0;
      for (const pr of list) {
        for (let i = 0; i < 3; i++) { pr.p[i] = pr.p0[i]; pr.v[i] = 0; pr.w[i] = 0; }
        for (let i = 0; i < 4; i++) pr.q[i] = pr.q0[i];
        Object.assign(pr, { awake: false, still: 0, awakeT: 0, moved: true, dirty: true, hit: 0, held: null, on: null });
        file(pr);
      }
    }
    return { list, step, reset, solidsOf, TYPES, get awake() { return list.filter(p => p.awake).length; } };
  }

  return { create, TYPES, boxBox, box };
})();
if (typeof module === 'object' && module.exports) module.exports = RaceProps;
