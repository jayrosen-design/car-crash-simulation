/* The garage's rigs: the Kestrel motorcycle, the Osprey drone and the Rampart tank (js/garage.js,
 * types 'bike', 'hover', 'tracked'). They aren't on the crash lattice: they crash as rigid bodies.
 *
 * spec(key): what RaceCar (vehicle.js), RaceWorld and the renderer need, from the model's data
 * (models/<key>.phys.js, window.RIG_PHYS, from tools/build-rig.py) and the garage entry: size, hubs,
 * mass (with the rider), tuning, armour, the parts (pivots, masses, the speed that breaks each off),
 * lamps, the hover height.
 *
 * crash(): the motorcycle's or the drone's crash as rigid bodies (wrecks.js), for the crash camera.
 * rider(): the motorcycle's rider, thrown off it: a jointed body of eleven segments (RIDER).
 *
 * DOM-free: global RaceRigs in the browser, module.exports in Node.
 */
const RaceRigs = (() => {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  const node = typeof module === 'object' && module.exports && typeof require === 'function';
  const Garage = root.CrashGarage || (node ? require('../garage.js') : null);
  const physOf = (key) => {
    const P = root.RIG_PHYS || (root.RIG_PHYS = {});
    if (!P[key] && node) { try { P[key] = require(require('path').join(__dirname, '..', '..', 'models', key + '.phys.js')); } catch (e) { /* not built */ } }
    return P[key];
  };
  const cache = {};

  // the rig's spec (null if its model isn't loaded)
  function spec(key) {
    if (cache[key]) return cache[key];
    const G = Garage.get(key), d = physOf(key);
    if (!G || G.type === 'car' || !d) return null;
    // the height band that meets props and other cars (from its own base): the drone's body, the
    // bike from just off the ground to the rider's helmet, the tank's hull and turret
    const band = { bike: [0.1, 1.15], hover: [0, 0.7], tracked: [0.05, 2.0] }[G.type];
    return (cache[key] = {
      key, rig: G.type, title: G.name, short: G.name, note: G.kind.toLowerCase(),
      massKg: G.rig.massKg + (G.rig.riderKg || 0), riderKg: G.rig.riderKg || 0,
      length: d.length, width: d.width, height: d.height, xMin: d.xMin, lo: d.lo, hi: d.hi,
      hubs: d.hubs, wheelRadius: d.wheelRadius,
      tune: G.rig.tune, armour: G.rig.armour || null,
      parts: d.parts, lamps: d.lamps, hover: d.hover,
      profileTop: d.profileTop, profileBottom: d.profileBottom,
      bodyLo: band[0], bodyHi: band[1],
      credit: d.credit, figure: G.rig.riderKg ? RIDER : null,
    });
  }
  const isRig = (key) => { const G = Garage.get(key); return !!G && G.type !== 'car'; };

  // ---------------------------------------------------------------- the motorcycle's rider: a jointed body
  /* Eleven rigid segments: pelvis, torso (with the shoulders), head (with the neck), upper arms,
   * forearms (with the hands), thighs, shanks (with the feet); left is -z. The joints: lumbar, neck,
   * shoulders and hips are balls, elbows and knees hinges.
   *
   * SEG: each segment's share of the rider's mass, its centre along it from the joint above, and its
   * radii of gyration across and along it (shares of its length), for men, from de Leva (1996),
   * "Adjustments to Zatsiorsky-Seluyanov's segment inertia parameters", J. Biomech. 29(9), table 4;
   * the torso (upper and middle trunk), the forearm with its hand and the shank with its foot are
   * put together by the parallel-axis theorem. The joints are the figure's own (its skeleton, as
   * posed on the bike): thigh, shank and upper arm come to 0.92, 0.89 and 0.91 of the table's
   * lengths for a man of 1.74 m, the forearm to 0.73 (the figure's are short). */
  const SEG = [   // name, the segment above, mass, centre, gyration across, along
    ['pelvis', -1, 0.1117, 0.389, 0.584, 0.587], ['torso', 0, 0.3229, 0.584, 0.378, 0.277], ['head', 1, 0.0694, 0.5, 0.309, 0.261],
    ['upperArmL', 1, 0.0271, 0.577, 0.277, 0.158], ['forearmL', 3, 0.0223, 0.675, 0.434, 0.123], ['upperArmR', 1, 0.0271, 0.577, 0.277, 0.158], ['forearmR', 5, 0.0223, 0.675, 0.434, 0.123],
    ['thighL', 0, 0.1416, 0.4095, 0.329, 0.149], ['shankL', 7, 0.057, 0.601, 0.372, 0.13], ['thighR', 0, 0.1416, 0.4095, 0.329, 0.149], ['shankR', 9, 0.057, 0.601, 0.372, 0.13]];
  const NS = SEG.length;
  const V3 = {
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    unit: (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; },
  };
  const both = (p, s) => [p[0], p[1], p[2] * s];   // a point given for the right side, on side s (1 or -1)
  /* The figure on the bike (metres, the bike's frame): from, to: each segment's two ends as it sits.
   * was: the leg as the model has it, for RigModels to turn it from (its knees are behind the hips and
   * its toes to the rear: the pose solved the wrong way round when it was exported). */
  const SEAT = (() => {
    const midHip = [-0.209, 0.9, 0], lumbar = [-0.215, 1.03, 0], neck = [-0.03, 1.345, 0], crown = [0.09, 1.56, 0];
    const shoulder = [-0.083, 1.27, 0.181], elbow = [0.142, 1.163, 0.244], wrist = [0.315, 1.082, 0.293];
    const hip = [-0.209, 0.9, 0.081], ankle = [-0.36, 0.58, 0.22], thigh = 0.387, shank = 0.393;
    // the knee: forward of the line from the hip to the ankle, a little outward, round the tank
    const l = V3.sub(ankle, hip), d = Math.hypot(...l), u = V3.unit(l), a = (d * d + thigh * thigh - shank * shank) / (2 * d);
    const out = [0.9, 0.34, 0.28], f = V3.unit(V3.add(out, u, -V3.dot(out, u))), knee = V3.add(V3.add(hip, u, a), f, Math.sqrt(thigh * thigh - a * a));
    const from = [midHip, lumbar, neck], to = [lumbar, neck, crown];
    for (const s of [-1, 1]) { from.push(both(shoulder, s), both(elbow, s)); to.push(both(elbow, s), both(wrist, s)); }
    for (const s of [-1, 1]) { from.push(both(hip, s), both(knee, s)); to.push(both(knee, s), both(ankle, s)); }
    return { from, to, was: { hip: [[-0.198, 0.894, -0.076], [-0.22, 0.907, 0.087]], knee: [[-0.58, 0.852, -0.035], [-0.602, 0.849, 0.06]], ankle: [[-0.36, 0.58, -0.22], [-0.36, 0.58, 0.22]], toe: [[-0.492, 0.388, -0.204], [-0.332, 0.378, 0.325]] } };
  })();
  /* The spheres the rider touches things with: segment, centre as seated (the right side's), radius. */
  const TOUCH = (() => {
    const K = SEAT.to[9], A = SEAT.to[10], mid = V3.add(SEAT.from[9], V3.sub(K, SEAT.from[9]), 0.55), calf = V3.add(K, V3.sub(A, K), 0.5), out = [];
    for (const [i, c, r] of [[0, [-0.21, 0.92, 0.065], 0.1], [1, [-0.18, 1.08, 0.045], 0.11], [1, [-0.07, 1.23, 0.07], 0.11], [2, [0.09, 1.465, 0], 0.105],
      [5, SEAT.from[5], 0.065], [5, SEAT.to[5], 0.047], [6, [0.235, 1.12, 0.27], 0.042], [6, [0.385, 1.045, 0.33], 0.052],
      [9, mid, 0.075], [9, K, 0.06], [10, calf, 0.055], [10, V3.add(A, [-0.035, -0.085, 0]), 0.04], [10, V3.add(A, [0.15, -0.09, 0.02]), 0.035]]) {
      out.push([i, c, r]);
      if (c[2]) out.push([i > 2 ? i - 2 : i, both(c, -1), r]);
    }
    return out;
  })();
  // which of them keep the limbs out of the body and each other: hands, knees and heels against the
  // trunk and head, and the left leg against the right
  const APART = (() => {
    const at = (i) => TOUCH.map((t, k) => t[0] === i ? k : -1).filter(k => k >= 0), out = [];
    const trunk = [0, 1, 2].flatMap(at), leg = (k) => [at(k)[1], ...at(k + 1).slice(0, 2)];
    for (const a of [at(4)[1], at(6)[1], at(7)[1], at(9)[1], at(8)[1], at(10)[1]]) for (const b of trunk) out.push([a, b]);
    for (const a of leg(7)) for (const b of leg(9)) out.push([a, b]);
    // (what already touches as the rider sits stays as close as that)
    return out.map(([a, b]) => [a, b, Math.min(TOUCH[a][2] + TOUCH[b][2], Math.hypot(...V3.sub(TOUCH[a][1], TOUCH[b][1])))]);
  })();

  const DEG = Math.PI / 180;
  /* The joints' limits, in the axes of the segment above (front, up, right): the middle of its flexion
   * and half its range; the middle of its abduction (away from the body) and half its range; half its
   * twist. Degrees, ordinary human ranges: a knee bends 0 to 140 and an elbow 0 to 145, one way only; a
   * hip -15 to 115, a shoulder -40 to 160; the back 45 forward and 15 back, the neck 45 each way. */
  const LIMITS = { torso: [-15, 30, 0, 22, 22], head: [0, 45, 0, 30, 50], upperArm: [60, 100, 25, 55, 50], forearm: [72.5, 72.5, 0, 0, 0], thigh: [50, 65, 14, 28, 30], shank: [-70, 70, 0, 0, 0] };
  // each segment's axes as it sits: x its front, y up along it, z to the right
  const SEATED = (() => {
    const B = [];
    const basis = (y, f) => { y = V3.unit(y); const x = V3.unit(V3.add(f, y, -V3.dot(f, y))); return [x, y, V3.cross(x, y)]; };
    const up = (i) => V3.sub(SEAT.from[i], SEAT.to[i]);
    B[0] = basis([0.2, 0.98, 0], [1, 0, 0]); B[1] = basis(V3.sub(SEAT.to[1], SEAT.from[1]), [1, 0, 0]); B[2] = basis([0.3, 0.95, 0], [1, 0, 0]);
    for (const [s, a] of [[-1, 3], [1, 5]]) {
      const f = [0.1, 0.8, -0.6 * s];   // the inside of the elbow: up and inward
      B[a] = basis(up(a), f);
      // the forearm bends about the upper arm's own axis, from straight
      B[a + 1] = basis(V3.add(up(a + 1), B[a][2], -V3.dot(up(a + 1), B[a][2])), B[a][0]);
      const h = a + 4, f1 = V3.sub(SEAT.to[h], SEAT.from[h]);   // the leg: the knee's front, out from the line hip to ankle
      const l = V3.unit(V3.sub(SEAT.to[h + 1], SEAT.from[h])), bulge = V3.add(f1, l, -V3.dot(f1, l));
      B[h] = basis(up(h), bulge); B[h + 1] = basis(up(h + 1), bulge);
    }
    return B;
  })();
  /* Each joint: its place; middle: the turn from the seated pose to the middle of its range; axes: the
   * flexion, abduction and twist axes there (all in the seated bike's frame); lim: half ranges (rad). */
  const JOINTS = SEG.map(([name, a], i) => {
    if (a < 0) return null;
    const L = LIMITS[name.replace(/[LR]$/, '')], P = SEATED[a], C = SEATED[i], side = name.endsWith('L') ? -1 : 1;
    const fl = L[0] * DEG, ab = -side * L[2] * DEG, cf = Math.cos(fl), sf = Math.sin(fl), ca = Math.cos(ab), sa = Math.sin(ab);
    const w = (v) => [0, 1, 2].map(k => P[0][k] * v[0] + P[1][k] * v[1] + P[2][k] * v[2]);
    // the middle: abducted about the front axis, then bent about the right one
    const M = [w([cf, sf, 0]), w([-sf * ca, cf * ca, sa]), w([sf * sa, -cf * sa, ca])];
    // the turn that takes the segment's seated axes C to M: M C^T
    const R = [0, 1, 2].map(c => [0, 1, 2].map(r => M[0][r] * C[0][c] + M[1][r] * C[1][c] + M[2][r] * C[2][c]));   // (its columns)
    const flex = P[2], twist = M[1], abd = V3.cross(twist, flex), an = Math.hypot(...abd);
    return { at: SEAT.from[i], middle: R, axes: [flex, abd.map(x => x / an), V3.cross(flex, abd.map(x => x / an))], lim: [L[1] * DEG, L[3] * DEG, L[4] * DEG] };
  });

  const RIDER = { seg: SEG, seat: SEAT, touch: TOUCH, joints: JOINTS };

  /* rider({ world (groundAt, terrain, collidersNear), massKg, p (the seat's pivot's place), pivot, q, v, w
   *   (the bike's motion as it lets go), W }): the jointed body, let go as it sat. Each 1/120 s goes in
   * SUB small steps, more the faster it moves (about REACH metres in each). In each, the speeds are
   * put right first: the joints hold, the contacts stop and rub, the stops stop, the joints' damping;
   * then the segments move, and the joints are put together again by moving them, as extended
   * position-based dynamics does (Mueller et al. 2020, "Detailed Rigid Body Simulation with Extended
   * Position Based Dynamics"), without that adding speed, so the fall gains no energy. No random
   * numbers: the same start gives the same fall to the bit.
   * step(dt, hull): one 1/120 s; hull: the bike's body, once it's to be touched (it pushes the rider;
   * the rider doesn't push it). Asleep once still. */
  const SUB = [8, 24], REACH = 0.018, MU = 0.6, BOUNCE = 0.1, NEAR = 0.03, PASSES = [10, 10], DAMP = [0, 12, 5, 5, 2, 5, 2, 8, 3.5, 8, 3.5];   // DAMP: each joint's, N m s/rad (muscles tensed)
  function rider(o) {
    const W = o.W, N = NS, G = 9.81;
    const P = new Float64Array(3 * N), Q = new Float64Array(4 * N), Vv = new Float64Array(3 * N), Om = new Float64Array(3 * N), U = new Float64Array(3 * N);
    const im = new Float64Array(N), it = new Float64Array(N), il = new Float64Array(N), com = [], ax = [];   // 1/mass, 1/inertia across and along
    for (let i = 0; i < N; i++) {
      const [, , m, c, kt, kl] = SEG[i], d = V3.sub(SEAT.to[i], SEAT.from[i]), L = Math.hypot(...d);
      im[i] = 1 / (m * o.massKg); it[i] = im[i] / (kt * L) ** 2; il[i] = im[i] / (kl * L) ** 2;
      com.push(V3.add(SEAT.from[i], d, c)); ax.push(d.map(x => x / L));
      const r = W.rot(o.q, V3.sub(com[i], o.pivot)), wr = V3.cross(o.w, r);
      for (let k = 0; k < 3; k++) { P[3 * i + k] = o.p[k] + r[k]; Vv[3 * i + k] = o.v[k] + wr[k]; Om[3 * i + k] = o.w[k]; }
      for (let k = 0; k < 4; k++) Q[4 * i + k] = o.q[k];
    }
    // turn v by segment i's orientation, into out at j
    function turn(i, v, out, j) {
      const x = Q[4 * i], y = Q[4 * i + 1], z = Q[4 * i + 2], w = Q[4 * i + 3], vx = v[0], vy = v[1], vz = v[2];
      const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
      out[j] = vx + w * tx + y * tz - z * ty; out[j + 1] = vy + w * ty + z * tx - x * tz; out[j + 2] = vz + w * tz + x * ty - y * tx;
    }
    const axes = (i) => turn(i, ax[i], U, 3 * i);
    for (let i = 0; i < N; i++) axes(i);
    // turn segment i by the small world rotation (x, y, z)
    function spin(i, x, y, z) {
      const a = 4 * i, qx = Q[a], qy = Q[a + 1], qz = Q[a + 2], qw = Q[a + 3]; x *= 0.5; y *= 0.5; z *= 0.5;
      const nx = qx + x * qw + y * qz - z * qy, ny = qy + y * qw + z * qx - x * qz, nz = qz + z * qw + x * qy - y * qx, nw = qw - x * qx - y * qy - z * qz;
      const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
      Q[a] = nx * l; Q[a + 1] = ny * l; Q[a + 2] = nz * l; Q[a + 3] = nw * l;
    }
    // the inverse inertia of i along the direction (x, y, z), squared length and all
    const along = (i, x, y, z) => { const d = U[3 * i] * x + U[3 * i + 1] * y + U[3 * i + 2] * z; return it[i] * (x * x + y * y + z * z) + (il[i] - it[i]) * d * d; };
    // a push J (in place: moves; else a change of speed) on i at r from its centre
    function push(i, rx, ry, rz, jx, jy, jz, place) {
      const a = 3 * i, tx = ry * jz - rz * jy, ty = rz * jx - rx * jz, tz = rx * jy - ry * jx, d = (il[i] - it[i]) * (U[a] * tx + U[a + 1] * ty + U[a + 2] * tz);
      const wx = it[i] * tx + d * U[a], wy = it[i] * ty + d * U[a + 1], wz = it[i] * tz + d * U[a + 2], m = im[i];
      if (place) { P[a] += jx * m; P[a + 1] += jy * m; P[a + 2] += jz * m; spin(i, wx, wy, wz); }
      else { Vv[a] += jx * m; Vv[a + 1] += jy * m; Vv[a + 2] += jz * m; Om[a] += wx; Om[a + 1] += wy; Om[a + 2] += wz; }
    }
    const soft = (i, rx, ry, rz, nx, ny, nz) => im[i] + along(i, ry * nz - rz * ny, rz * nx - rx * nz, rx * ny - ry * nx);
    // the joints, in their two segments' own frames
    const JP = JOINTS.map((j, i) => {
      if (!j) return null;
      const a = SEG[i][1], c = W.conj(W.fromAxes(...j.middle));
      return { a, ra: V3.sub(j.at, com[a]), rb: V3.sub(j.at, com[i]), c, axes: j.axes, lim: j.lim };
    });
    const ra = new Float64Array(3), rb = new Float64Array(3), e3 = [0, 0, 0], ang = [0, 0, 0];
    // joint i's bend from the middle of its range: flexion, abduction, twist (rad), into ang
    function angles(i) {
      const J = JP[i], a = 4 * J.a, b = 4 * i, c = J.c;
      // the child as the parent sees it, less the middle: conj(qa) qb conj(middle)
      const ax_ = -Q[a], ay = -Q[a + 1], az = -Q[a + 2], aw = Q[a + 3], bx = Q[b], by = Q[b + 1], bz = Q[b + 2], bw = Q[b + 3];
      const rx = aw * bx + ax_ * bw + ay * bz - az * by, ry = aw * by - ax_ * bz + ay * bw + az * bx, rz = aw * bz + ax_ * by - ay * bx + az * bw, rw = aw * bw - ax_ * bx - ay * by - az * bz;
      let x = rw * c[0] + rx * c[3] + ry * c[2] - rz * c[1], y = rw * c[1] - rx * c[2] + ry * c[3] + rz * c[0], z = rw * c[2] + rx * c[1] - ry * c[0] + rz * c[3], w = rw * c[3] - rx * c[0] - ry * c[1] - rz * c[2];
      if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
      const s = Math.sqrt(x * x + y * y + z * z), k = s > 1e-9 ? 2 * Math.atan2(s, w) / s : 2;
      for (let n = 0; n < 3; n++) { const A = J.axes[n]; ang[n] = k * (x * A[0] + y * A[1] + z * A[2]); }
      return ang;
    }
    const OX = new Float64Array(3 * N);   // each joint's way past its stops this small step (a unit vector), or none
    // an even and opposite twist about (x, y, z) on the joint's two segments, on the speeds
    function twist(a, i, x, y, z, k) {
      for (let n = 0; n < 2; n++) { const b = n ? i : a, s = n ? k : -k, e = 3 * b, d = (il[b] - it[b]) * (U[e] * x + U[e + 1] * y + U[e + 2] * z); Om[e] += s * (it[b] * x + d * U[e]); Om[e + 1] += s * (it[b] * y + d * U[e + 1]); Om[e + 2] += s * (it[b] * z + d * U[e + 2]); }
    }
    function joint(i) {
      const J = JP[i], a = J.a;
      OX[3 * i] = OX[3 * i + 1] = OX[3 * i + 2] = 0;
      // past its limits: back by what it's over
      angles(i);
      let over = false, off = 0; e3[0] = e3[1] = e3[2] = 0;
      for (let n = 0; n < 3; n++) {
        const l = J.lim[n], x = ang[n] > l ? ang[n] - l : ang[n] < -l ? ang[n] + l : 0;
        if (x) { over = true; off = Math.max(off, 0.1 * Math.abs(x)); const A = J.axes[n]; e3[0] += x * A[0]; e3[1] += x * A[1]; e3[2] += x * A[2]; }
      }
      if (over) {
        turn(a, e3, ra, 0);
        const x = ra[0], y = ra[1], z = ra[2], th = x * x + y * y + z * z;
        if (th > 1e-16) {
          const q = 1 / Math.sqrt(th); OX[3 * i] = x * q; OX[3 * i + 1] = y * q; OX[3 * i + 2] = z * q;
          const k = th / (along(a, x, y, z) + along(i, x, y, z));
          for (let n = 0; n < 2; n++) { const b = n ? i : a, sg = n ? -k : k, e = 3 * b, d = (il[b] - it[b]) * (U[e] * x + U[e + 1] * y + U[e + 2] * z); spin(b, sg * (it[b] * x + d * U[e]), sg * (it[b] * y + d * U[e + 1]), sg * (it[b] * z + d * U[e + 2])); }
        }
      }
      // the two halves of the joint, together
      turn(a, J.ra, ra, 0); turn(i, J.rb, rb, 0);
      const dx = P[3 * a] + ra[0] - P[3 * i] - rb[0], dy = P[3 * a + 1] + ra[1] - P[3 * i + 1] - rb[1], dz = P[3 * a + 2] + ra[2] - P[3 * i + 2] - rb[2], d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < 1e-12) return off;
      const nx = dx / d, ny = dy / d, nz = dz / d, l = d / (soft(a, ra[0], ra[1], ra[2], nx, ny, nz) + soft(i, rb[0], rb[1], rb[2], nx, ny, nz));
      push(a, ra[0], ra[1], ra[2], -nx * l, -ny * l, -nz * l, true); push(i, rb[0], rb[1], rb[2], nx * l, ny * l, nz * l, true);
      return Math.max(off, d);
    }
    function gap(i) { const J = JP[i], a = J.a; turn(a, J.ra, ra, 0); turn(i, J.rb, rb, 0); return Math.hypot(P[3 * a] + ra[0] - P[3 * i] - rb[0], P[3 * a + 1] + ra[1] - P[3 * i + 1] - rb[1], P[3 * a + 2] + ra[2] - P[3 * i + 2] - rb[2]); }

    // what the spheres touch: this small step's contacts (jn, fx..: the push and the friction so far)
    const TS = TOUCH.map(([i, c, r]) => ({ i, l: V3.sub(c, com[i]), r })), C = new Float64Array(3 * TS.length), R3 = new Float64Array(3 * TS.length), ground = TS.map(() => ({ h: 0, gx: 0, gz: 0, x: 0, z: 0 }));
    const cons = []; let nc = 0;
    function contact(s, nx, ny, nz, pen, vx, vy, vz) {
      const { i, r } = TS[s], a = 3 * s, rx = R3[a] - nx * r, ry = R3[a + 1] - ny * r, rz = R3[a + 2] - nz * r;
      const b = 3 * i, vn = (Vv[b] + Om[b + 1] * rz - Om[b + 2] * ry - vx) * nx + (Vv[b + 1] + Om[b + 2] * rx - Om[b] * rz - vy) * ny + (Vv[b + 2] + Om[b] * ry - Om[b + 1] * rx - vz) * nz;
      if (pen < 0 && vn * hs > pen) return;   // near, but it won't get there in this small step
      const c = cons[nc] || (cons[nc] = {}), k = soft(i, rx, ry, rz, nx, ny, nz); nc++;
      c.i = i; c.rx = rx; c.ry = ry; c.rz = rz; c.nx = nx; c.ny = ny; c.nz = nz; c.k = k; c.vx = vx; c.vy = vy; c.vz = vz; c.jn = 0; c.fx = c.fy = c.fz = 0;
      c.want = pen < 0 ? pen / hs : vn < -1 ? -BOUNCE * vn : 0;   // (only as fast as takes it there)
      if (pen <= 0) return;
      const l = pen / k;
      push(i, rx, ry, rz, nx * l, ny * l, nz * l, true);
      place(s);
    }
    function place(s) { const { i, l } = TS[s], a = 3 * s; turn(i, l, R3, a); C[a] = P[3 * i] + R3[a]; C[a + 1] = P[3 * i + 1] + R3[a + 1]; C[a + 2] = P[3 * i + 2] + R3[a + 2]; }

    let still = 0, calm = 0, asleep = false, hs = 0;
    const HC = [];   // the bike's spheres
    function step(dt, hull) {
      if (asleep) return;
      let top = 0; for (let i = 0; i < N; i++) top = Math.max(top, Vv[3 * i] ** 2 + Vv[3 * i + 1] ** 2 + Vv[3 * i + 2] ** 2);
      const n = Math.max(SUB[0], Math.min(SUB[1], Math.ceil(Math.sqrt(top) * dt / REACH))), h = dt / n; hs = h;
      // what's near, once a step: the ground under each sphere (a plane), the buildings, posts and the car
      for (let s = 0; s < TS.length; s++) { place(s); const g = ground[s]; g.x = C[3 * s]; g.z = C[3 * s + 2]; o.world.groundAt(g.x, g.z, g); }
      const near = o.world.collidersNear(P[3], P[5], 2).filter(b => reach(b, 1.5 + Math.sqrt(top) * dt)), base = near.length ? o.world.terrain(P[3], P[5]) : 0;
      if (hull) hull.spheres.forEach((q, k) => { HC[k] = W.rot(hull.q, q, HC[k] || [0, 0, 0]); });
      for (const b of near) if (b.box) { b.c_ = Math.cos(b.angle); b.s_ = Math.sin(b.angle); }
      for (let sub = 0; sub < n; sub++) {
        for (let i = 0; i < N; i++) { Vv[3 * i + 1] -= G * h; axes(i); }
        nc = 0; na = 0;
        for (let s = 0; s < TS.length; s++) {
          place(s);
          const a = 3 * s, r = TS[s].r, g = ground[s], pen = g.h + g.gx * (C[a] - g.x) + g.gz * (C[a + 2] - g.z) + r - C[a + 1];
          if (pen > -NEAR) { const nl = 1 / Math.sqrt(1 + g.gx * g.gx + g.gz * g.gz); contact(s, -g.gx * nl, nl, -g.gz * nl, pen * nl, 0, 0, 0); }
          for (let k = 0; k < near.length; k++) wall(s, near[k], base);
          if (hull) bike(s, hull, sub * h);
        }
        for (let k = 0; k < APART.length; k++) apart(APART[k]);
        // the speeds: the joints hold, the contacts stop what goes into them and rub, the joints resist turning
        for (let pass = 0, off = 1; pass < PASSES[0] && off > 0.25; pass++) {
          off = 0;
          for (let i = 1; i < N; i++) off = Math.max(off, steady(i));
          for (let k = 0; k < na; k++) part(k);
          for (let k = 0; k < nc; k++) rub(cons[k]);
        }
        for (let i = 1; i < N; i++) damp(i, h);
        // on it goes, turning with its angular momentum kept: L = I w, then w from L with the inertia where it's got to
        for (let i = 0; i < N; i++) {
          const a = 3 * i;
          for (let k = 0; k < 3; k++) P[a + k] += h * Vv[a + k];
          const d = (1 / il[i] - 1 / it[i]) * (U[a] * Om[a] + U[a + 1] * Om[a + 1] + U[a + 2] * Om[a + 2]), Lx = Om[a] / it[i] + d * U[a], Ly = Om[a + 1] / it[i] + d * U[a + 1], Lz = Om[a + 2] / it[i] + d * U[a + 2];
          spin(i, h * Om[a], h * Om[a + 1], h * Om[a + 2]); axes(i);
          const e = (il[i] - it[i]) * (U[a] * Lx + U[a + 1] * Ly + U[a + 2] * Lz);
          Om[a] = it[i] * Lx + e * U[a]; Om[a + 1] = it[i] * Ly + e * U[a + 1]; Om[a + 2] = it[i] * Lz + e * U[a + 2];
        }
        // the joints put together again, inside their stops: places only, no speed comes of it
        for (let pass = 0, off = 1; pass < PASSES[1] && off > 0.004; pass++) { off = 0; for (let i = 1; i < N; i++) off = Math.max(off, joint(i)); }
      }
      // and out of the ground, for the picture: what the joints pushed under
      for (let pass = 0; pass < 3; pass++) {
        let deep = 0;
        for (let i = 0; i < N; i++) axes(i);
        for (let s = 0; s < TS.length; s++) {
          place(s);
          const a = 3 * s, g = ground[s], pen = g.h + g.gx * (C[a] - g.x) + g.gz * (C[a + 2] - g.z) + TS[s].r - C[a + 1];
          if (pen > 0.002) { deep = pen; const i = TS[s].i, ry = R3[a + 1] - TS[s].r; push(i, R3[a], ry, R3[a + 2], 0, pen / soft(i, R3[a], ry, R3[a + 2], 0, 1, 0), 0, true); }
        }
        if (!deep) break;
        for (let i = 1; i < N; i++) joint(i);
      }
      let v2 = 0; for (let i = 0; i < N; i++) v2 = Math.max(v2, Vv[3 * i] ** 2 + Vv[3 * i + 1] ** 2 + Vv[3 * i + 2] ** 2 + 0.03 * (Om[3 * i] ** 2 + Om[3 * i + 1] ** 2 + Om[3 * i + 2] ** 2));
      // nearly still for a while: what's left dies away, and it sleeps
      still = v2 < 0.05 ? still + dt : 0; calm = v2 < 1 ? calm + dt : 0;
      if (calm > 0.3) for (let i = 0; i < 3 * N; i++) { Vv[i] *= 0.94; Om[i] *= 0.94; }
      if (still > 0.4 || calm > 1.5) { asleep = true; Vv.fill(0); Om.fill(0); }
    }
    // is the collider within d of the torso?
    function reach(b, d) {
      const x = P[3] - b.x, z = P[5] - b.z;
      if (!b.box) return Math.hypot(x, z) < b.r + d;
      const c = Math.cos(b.angle), sn = Math.sin(b.angle);
      return Math.abs(x * c + z * sn) < b.hx + d && Math.abs(-x * sn + z * c) < b.hz + d;
    }
    // sphere s against a building, a car (boxes) or a post
    function wall(s, b, base) {
      const a = 3 * s, r = TS[s].r, top = base + b.height, x = C[a] - b.x, z = C[a + 2] - b.z, y = C[a + 1];
      if (y - r > top + NEAR) return;
      if (!b.box) { const d = Math.hypot(x, z); if (d < b.r + r + NEAR && d > 1e-6) contact(s, x / d, 0, z / d, b.r + r - d, 0, 0, 0); return; }
      const c = b.c_, sn = b.s_, u = x * c + z * sn, w = -x * sn + z * c;
      if (Math.abs(u) > b.hx + r + NEAR || Math.abs(w) > b.hz + r + NEAR) return;
      const du = u - Math.max(-b.hx, Math.min(b.hx, u)), dw = w - Math.max(-b.hz, Math.min(b.hz, w)), dy = y - Math.min(top, y), d = Math.sqrt(du * du + dw * dw + dy * dy);
      if (d > 1e-6) { if (d < r + NEAR) contact(s, (du * c - dw * sn) / d, dy / d, (du * sn + dw * c) / d, r - d, 0, 0, 0); return; }
      const pu = b.hx - Math.abs(u), pw = b.hz - Math.abs(w), pt = top - y, su = u < 0 ? -1 : 1, sw = w < 0 ? -1 : 1;   // inside: out the nearest way
      if (pt < pu && pt < pw) contact(s, 0, 1, 0, pt + r, 0, 0, 0);
      else if (pu < pw) contact(s, su * c, 0, su * sn, pu + r, 0, 0, 0);
      else contact(s, -sw * sn, 0, sw * c, pw + r, 0, 0, 0);
    }
    function bike(s, H, t) {
      const a = 3 * s;
      const x = C[a] - H.p[0] - H.v[0] * t, y = C[a + 1] - H.p[1] - H.v[1] * t, z = C[a + 2] - H.p[2] - H.v[2] * t;
      if (x * x + y * y + z * z > (H.rad + TS[s].r) ** 2) return;
      for (let k = 0; k < H.spheres.length; k++) {
        const S = H.spheres[k], c = HC[k], dx = x - c[0], dy = y - c[1], dz = z - c[2], d = Math.sqrt(dx * dx + dy * dy + dz * dz), rr = S[3] + TS[s].r;
        // (deep in it at first, astride: eased out)
        if (d < rr && d > 1e-6) contact(s, dx / d, dy / d, dz / d, Math.min(rr - d, 0.002), H.v[0] + H.w[1] * c[2] - H.w[2] * c[1], H.v[1] + H.w[2] * c[0] - H.w[0] * c[2], H.v[2] + H.w[0] * c[1] - H.w[1] * c[0]);
      }
    }
    // two of the rider's own spheres
    function apart(q) {
      const a = 3 * q[0], b = 3 * q[1], dx = C[a] - C[b], dy = C[a + 1] - C[b + 1], dz = C[a + 2] - C[b + 2], d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= q[2] * q[2] || d2 < 1e-10) return;
      const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, nz = dz / d, i = TS[q[0]].i, j = TS[q[1]].i;
      const l = (q[2] - d) / (soft(i, R3[a], R3[a + 1], R3[a + 2], nx, ny, nz) + soft(j, R3[b], R3[b + 1], R3[b + 2], nx, ny, nz));
      const c = pairs[na] || (pairs[na] = {}); na++;
      c.q = q; c.nx = nx; c.ny = ny; c.nz = nz;
      push(i, R3[a], R3[a + 1], R3[a + 2], nx * l, ny * l, nz * l, true); push(j, R3[b], R3[b + 1], R3[b + 2], -nx * l, -ny * l, -nz * l, true);
      place(q[0]); place(q[1]);
    }
    // no closer: two spheres that touch, on the speeds
    const pairs = []; let na = 0;
    function part(k) {
      const { q, nx, ny, nz } = pairs[k], a = 3 * q[0], b = 3 * q[1], i = TS[q[0]].i, j = TS[q[1]].i, m = 3 * i, n = 3 * j;
      const v = (Vv[m] + Om[m + 1] * R3[a + 2] - Om[m + 2] * R3[a + 1] - Vv[n] - Om[n + 1] * R3[b + 2] + Om[n + 2] * R3[b + 1]) * nx + (Vv[m + 1] + Om[m + 2] * R3[a] - Om[m] * R3[a + 2] - Vv[n + 1] - Om[n + 2] * R3[b] + Om[n] * R3[b + 2]) * ny + (Vv[m + 2] + Om[m] * R3[a + 1] - Om[m + 1] * R3[a] - Vv[n + 2] - Om[n] * R3[b + 1] + Om[n + 1] * R3[b]) * nz;
      if (v >= 0) return;
      const l = -v / (soft(i, R3[a], R3[a + 1], R3[a + 2], nx, ny, nz) + soft(j, R3[b], R3[b + 1], R3[b + 2], nx, ny, nz));
      push(i, R3[a], R3[a + 1], R3[a + 2], nx * l, ny * l, nz * l, false); push(j, R3[b], R3[b + 1], R3[b + 2], -nx * l, -ny * l, -nz * l, false);
    }
    // a contact's bounce and friction, on the speeds
    function rub(c) {
      const a = 3 * c.i, { rx, ry, rz, nx, ny, nz } = c;
      let vx = Vv[a] + Om[a + 1] * rz - Om[a + 2] * ry - c.vx, vy = Vv[a + 1] + Om[a + 2] * rx - Om[a] * rz - c.vy, vz = Vv[a + 2] + Om[a] * ry - Om[a + 1] * rx - c.vz;
      const vn = vx * nx + vy * ny + vz * nz, j0 = c.jn, jn = (c.jn = Math.max(0, j0 + (c.want - vn) / c.k)) - j0;
      push(c.i, rx, ry, rz, nx * jn, ny * jn, nz * jn, false);
      vx = Vv[a] + Om[a + 1] * rz - Om[a + 2] * ry - c.vx; vy = Vv[a + 1] + Om[a + 2] * rx - Om[a] * rz - c.vy; vz = Vv[a + 2] + Om[a] * ry - Om[a + 1] * rx - c.vz;
      const v2 = vx * nx + vy * ny + vz * nz; vx -= v2 * nx; vy -= v2 * ny; vz -= v2 * nz;
      const vt = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (vt < 1e-6) return;
      const j = 1 / soft(c.i, rx, ry, rz, vx / vt, vy / vt, vz / vt);
      let fx = c.fx - vx * j, fy = c.fy - vy * j, fz = c.fz - vz * j;
      const f = Math.sqrt(fx * fx + fy * fy + fz * fz), top = MU * c.jn;
      if (f > top) { const q = top / f; fx *= q; fy *= q; fz *= q; }
      push(c.i, rx, ry, rz, fx - c.fx, fy - c.fy, fz - c.fz, false);
      c.fx = fx; c.fy = fy; c.fz = fz;
    }
    // a joint's halves move as one, a hinge turns only about its axis, and at a stop it goes no further
    function steady(i) {
      const J = JP[i], a = J.a, p = 3 * a, c = 3 * i;
      if (OX[c] || OX[c + 1] || OX[c + 2]) {
        const x = OX[c], y = OX[c + 1], z = OX[c + 2], w = (Om[c] - Om[p]) * x + (Om[c + 1] - Om[p + 1]) * y + (Om[c + 2] - Om[p + 2]) * z;
        if (w > 0) twist(a, i, x, y, z, -w / (along(a, x, y, z) + along(i, x, y, z)));
      }
      if (!J.lim[2]) for (let n = 1; n < 3; n++) {
        turn(a, J.axes[n], ra, 0);
        const x = ra[0], y = ra[1], z = ra[2], w = (Om[c] - Om[p]) * x + (Om[c + 1] - Om[p + 1]) * y + (Om[c + 2] - Om[p + 2]) * z;
        twist(a, i, x, y, z, -w / (along(a, x, y, z) + along(i, x, y, z)));
      }
      turn(a, J.ra, ra, 0); turn(i, J.rb, rb, 0);
      const x = Vv[p] + Om[p + 1] * ra[2] - Om[p + 2] * ra[1] - Vv[c] - Om[c + 1] * rb[2] + Om[c + 2] * rb[1], y = Vv[p + 1] + Om[p + 2] * ra[0] - Om[p] * ra[2] - Vv[c + 1] - Om[c + 2] * rb[0] + Om[c] * rb[2], z = Vv[p + 2] + Om[p] * ra[1] - Om[p + 1] * ra[0] - Vv[c + 2] - Om[c] * rb[1] + Om[c + 1] * rb[0], v = Math.sqrt(x * x + y * y + z * z);
      if (v < 1e-9) return 0;
      const nx = x / v, ny = y / v, nz = z / v, j = v / (soft(a, ra[0], ra[1], ra[2], nx, ny, nz) + soft(i, rb[0], rb[1], rb[2], nx, ny, nz));
      push(a, ra[0], ra[1], ra[2], -nx * j, -ny * j, -nz * j, false); push(i, rb[0], rb[1], rb[2], nx * j, ny * j, nz * j, false);
      return v;
    }
    // the joint's damping: the two segments' turning evened out
    function damp(i, h) {
      const a = 3 * JP[i].a, b = 3 * i, x = Om[b] - Om[a], y = Om[b + 1] - Om[a + 1], z = Om[b + 2] - Om[a + 2], w2 = x * x + y * y + z * z;
      if (w2 < 1e-12) return;
      const w = (along(JP[i].a, x, y, z) + along(i, x, y, z)) / w2, k = (1 - Math.exp(-DAMP[i] * w * h)) / w;
      twist(JP[i].a, i, x, y, z, -k);
    }
    function clear() { let y = Infinity; const g = {}; for (let s = 0; s < TS.length; s++) { place(s); y = Math.min(y, C[3 * s + 1] - TS[s].r - o.world.groundAt(C[3 * s], C[3 * s + 2], g).h); } return y; }
    return {
      step, P, Q, V: Vv, W: Om, angles, gap, get asleep() { return asleep; },
      // a change of speed for one segment (what the bike does to it as it lets go)
      kick(i, dv) { for (let k = 0; k < 3; k++) Vv[3 * i + k] += dv[k]; },
      // what's drawn: the seat pivot's place and turn, then each segment's turn as the one above sees it
      // (squeezed between a wall and the road he can be a few cm into it for an instant: drawn on top)
      pose() {
        const q = [Q[0], Q[1], Q[2], Q[3]], r = W.rot(q, V3.sub(o.pivot, com[0]));
        return [P[0] + r[0], P[1] + r[1] + Math.max(0, -clear()), P[2] + r[2], ...q];
      },
      // (a hard blow can push a joint a few degrees past its stop for an instant: drawn at the stop)
      limbs() {
        const out = new Float32Array(4 * (N - 1));
        for (let i = 1; i < N; i++) {
          const J = JP[i], v = [0, 0, 0];
          angles(i);
          for (let n = 0; n < 3; n++) { const x = Math.max(-J.lim[n], Math.min(J.lim[n], ang[n])); for (let k = 0; k < 3; k++) v[k] += x * J.axes[n][k]; }
          const a = Math.hypot(...v), s = a > 1e-9 ? Math.sin(a / 2) / a : 0.5;
          out.set(W.qmul([v[0] * s, v[1] * s, v[2] * s, Math.cos(a / 2)], W.conj(J.c)), 4 * (i - 1));
        }
        return out;
      },
      energy() {
        let E = 0;
        for (let i = 0; i < N; i++) { const a = 3 * i, d = U[a] * Om[a] + U[a + 1] * Om[a + 1] + U[a + 2] * Om[a + 2], w2 = Om[a] ** 2 + Om[a + 1] ** 2 + Om[a + 2] ** 2; E += 0.5 / im[i] * (Vv[a] ** 2 + Vv[a + 1] ** 2 + Vv[a + 2] ** 2) + 0.5 * ((w2 - d * d) / it[i] + d * d / il[i]) + G * P[a + 1] / im[i]; }
        return E;
      },
      // how far each sphere's lowest point is above the ground, the least of them
      clear,
    };
  }

  // ---------------------------------------------------------------- rigid crashes (the bike, the drone)
  /* crash({ level, car (the rig's RaceCar, at the moment before it touched), other: { x, z, hx, hz,
   *   angle, height } (the box of the car it hit, held still: a 285 kg bike hardly moves a car) or null,
   *   W (DestructionWrecks), seed }) -> a crash for the crash camera, worked out at once: 1.6 s of the
   * rig as rigid bodies (wrecks.js) against the ground, the buildings and that car. Its parts come off
   * at their break-off speeds (BREAK_, with what hangs on them), the rider is thrown at the first hit
   * (a jointed body: rider()), a motorcycle always goes over. Returns { mode: 'rigid', F (t, axes: the hull's position, forward,
   * up), T0 (first contact), events (first, contact, detach), debris, glass: [], done: true, lift: 0,
   * unitView(0): the pieces' poses and the rider's limbs (the turns rider.limbs() gives) for RigModels.play } */
  function crash(o) {
    const W = o.W, { level, car } = o, S = car.spec, pose = car.pose, DT = 1 / 120;
    const extra = o.other ? [Object.assign({ box: true }, o.other)] : [];
    const world = {
      groundAt: (x, z, out) => level.groundAt ? level.groundAt(x, z, out) : Object.assign(out, { h: 0, gx: 0, gz: 0 }),
      terrain: (x, z) => level.terrain ? level.terrain(x, z) : 0,
      collidersNear: (x, z, r) => level.collidersNear(x, z, r).concat(extra.filter(b => Math.hypot(b.x - x, b.z - z) < r + Math.hypot(b.hx, b.hz))),
    };
    // to the rider a car isn't a box: they go over its bonnet, up its windscreen, over its roof (the box
    // in three steps, by a car's usual proportions; a van, bus or truck stays a box)
    const B = o.other, step = (half, back, wide, top) => ({ box: true, x: B.x - Math.cos(B.angle) * back * B.hx, z: B.z - Math.sin(B.angle) * back * B.hx, hx: half * B.hx, hz: wide * B.hz, angle: B.angle, height: top * B.height });
    const shape = !B ? [] : B.height > 1.75 ? extra : [step(1, 0, 1, 0.62), step(0.56, 0.1, 0.86, 0.82), step(0.36, 0.14, 0.72, 1)];
    const street = Object.assign({}, world, { collidersNear: (x, z, r) => level.collidersNear(x, z, r).concat(shape) });
    let seed = (o.seed || 5) >>> 0;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const sim = W.create(world, { vmax: 90, seed });
    // the pieces that can come off: a part and everything hanging on it (a rotor on its arm)
    const kids = (name) => S.parts.filter(p => p.parent === name).flatMap(p => [p, ...kids(p.name)]);
    const pieces = S.parts.filter(p => /^(BREAK_|RIDER_)/.test(p.name)).map(p => {
      const all = [p, ...kids(p.name)], lo = [0, 1, 2].map(i => Math.min(...all.map(q => q.lo[i]))), hi = [0, 1, 2].map(i => Math.max(...all.map(q => q.hi[i])));
      return { part: p, name: p.name, rider: p.name.startsWith('RIDER_'), mass: all.reduce((m, q) => m + q.mass, 0), lo, hi, body: null };
    });
    const loose = pieces.reduce((m, pc) => m + pc.mass, 0);
    const lean = S.rig === 'bike' ? -(car.lean || 0) : 0;
    const q0 = W.qmul(W.yawQ(pose.heading), [Math.sin(lean / 2), 0, 0, Math.cos(lean / 2)]);
    const hull = sim.add({ kind: 'chunk', key: S.key, p: [pose.x, car.y, pose.z], q: q0, v: [car.vx, car.vy || 0, car.vz], w: [0, -car.yaw, 0],
      m: S.massKg - loose, lo: S.lo, hi: S.hi, rMax: 0.3 });
    hull.clan = 1;
    const F = { t: [], axes: [], unitAxes: [[]] }, poses = [], events = [], debris = [];
    let T0 = -1, riderAt = -1;
    function detach(pc, t, dv) {
      if (pc.rider) { letGo(pc, t); return; }
      const piv = pc.part.pivot, r = W.rot(hull.q, piv, [0, 0, 0]);
      const p = [hull.p[0] + r[0], hull.p[1] + r[1], hull.p[2] + r[2]];
      const wr = [hull.w[1] * r[2] - hull.w[2] * r[1], hull.w[2] * r[0] - hull.w[0] * r[2], hull.w[0] * r[1] - hull.w[1] * r[0]];
      const kick = 0.5;   // pieces scatter
      const v = [hull.v[0] + wr[0] + (rnd() - 0.5) * 4 * kick, hull.v[1] + wr[1] + 1.5 + rnd() * 2, hull.v[2] + wr[2] + (rnd() - 0.5) * 4 * kick];
      pc.body = sim.add({ kind: 'chunk', key: pc.name, p, q: hull.q.slice(), v, w: [(rnd() - 0.5) * 8, (rnd() - 0.5) * 8, (rnd() - 0.5) * 8], m: Math.max(0.5, pc.mass),
        lo: pc.lo.map((x, i) => x - piv[i]), hi: pc.hi.map((x, i) => x - piv[i]), rMax: 0.2 });
      debris.push({ name: pc.name, kind: 'part', t });
      events.push({ t, type: 'detach', x: p[0], y: p[1], z: p[2], mass: pc.mass, mag: dv * 300, part: pc.name });
    }
    // the rider carries on as the bike was going before the hit (v0, w0), over the front: the tank,
    // against the hips and thighs, holds them back and lifts them, so the body goes over forwards
    let man = null, v0 = null, w0 = null;
    const limbs = [];
    function letGo(pc, t) {
      const piv = pc.part.pivot, r = W.rot(hull.q, piv), sp = Math.hypot(v0[0], v0[2]), up = Math.min(3.5, 1 + 0.12 * sp) * (0.8 + 0.4 * rnd()), side = (rnd() - 0.5) * 0.08 * sp;
      const p = V3.add(hull.p, r);
      man = rider({ world: street, massKg: pc.mass, p, pivot: piv, q: hull.q, v: V3.add(v0, V3.cross(w0, r)), w: w0, W });
      for (const i of [0, 7, 9]) man.kick(i, [-0.25 * v0[0], up, -0.25 * v0[2]]);
      if (sp > 0.1) man.kick(1, [-v0[2] / sp * side, 0, v0[0] / sp * side]);
      pc.body = man; riderAt = t;
      debris.push({ name: pc.name, kind: 'rider', t });
      events.push({ t, type: 'detach', x: p[0], y: p[1], z: p[2], mass: pc.mass, mag: sp * 300, part: pc.name });
    }
    for (let i = 0, t = 0; i <= 192; i++, t += DT) {
      if (i > 0) {
        v0 = hull.v.slice(); w0 = hull.w.slice();
        const { events: ev } = sim.step(DT);
        for (const e of ev) {
          if (e.type !== 'hit' || e.body !== hull) continue;
          if (T0 < 0) {
            T0 = t;
            events.push({ t, type: 'first', x: e.x, y: e.y, z: e.z, mag: e.dv * 300 });
            if (S.rig === 'bike') {   // over it goes: a roll, and the nose pitched down
              const side = rnd() < 0.5 ? -1 : 1, f = W.rot(hull.q, [1, 0, 0], [0, 0, 0]);
              sim.applyImpulse(hull, [0, 0.7, 0], [-f[2] * side * hull.m * 3, hull.m * 1.5, f[0] * side * hull.m * 3]);
            }
          } else events.push({ t, type: 'contact', x: e.x, y: e.y, z: e.z, mag: e.dv * 300 });
          for (const pc of pieces) if (!pc.body && (pc.rider ? e.dv > 3 : e.dv >= (pc.part.breakDv || 99))) detach(pc, t, e.dv);
        }
        if (man) man.step(DT, t - riderAt > 0.4 ? hull : null);
      }
      const f = W.rot(hull.q, [1, 0, 0], [0, 0, 0]), u = W.rot(hull.q, [0, 1, 0], [0, 0, 0]);
      const ax = [hull.p[0], hull.p[1], hull.p[2], f[0], f[1], f[2], u[0], u[1], u[2]];
      F.t.push(t); F.axes.push(ax); F.unitAxes[0].push(ax);
      poses.push([hull.p.concat(hull.q)].concat(pieces.map(pc => pc.body ? pc.rider ? pc.body.pose() : pc.body.p.concat(pc.body.q) : null)));
      limbs.push(man ? man.limbs() : null);
    }
    const view = { rigid: true, frames: { t: F.t, axes: F.axes, poses, limbs }, pieces: pieces.map(pc => pc.name) };
    return { mode: 'rigid', F, T0: T0 < 0 ? 0 : T0, t: F.t[F.t.length - 1], events, debris, glass: [], done: true, result: null, lift: 0,
      cfg: { units: [{ key: S.key }] }, firstFrameMs: 0, tick() {}, stop() {}, unitView: () => view };
  }

  return { spec, isRig, crash, rider, RIDER };
})();
if (typeof module === 'object' && module.exports) module.exports = RaceRigs;
