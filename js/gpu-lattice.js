/* The car lattice on the GPU (WebGPU compute, WGSL): an opt-in alternative to the inner loop of
 * physics.js createImpactSim (cfg.gpu). It covers the rigid barrier, the brick wall, the offset
 * barrier with or without its honeycomb face, the pole, the game modes' world of boxes and posts
 * (boxes can move at a steady speed and have a roof to land on) on level or uneven ground, and several
 * cars colliding with each other. What comes off the cars stays on the CPU (physics.js looseSteps), as
 * does which bricks still hang from the footing.
 *
 * Each step runs the same equations as the CPU solver: predict; the lattice's distance constraints
 * (XPBD with damping, plastic yield and its rest-length limits); contacts with the ground, the
 * barrier or obstacle, the honeycomb and the other cars; Coulomb friction (rolling along the car for
 * the wheel nodes); velocities. Two things differ:
 * - the order. The CPU projects the constraints one after the other (Gauss-Seidel); here they are
 *   split into colour groups, no two in a group sharing a node, projected in parallel group by group.
 *   Car-against-car contacts are gathered per node from the same positions (Jacobi) instead of one
 *   after the other. The honeycomb is crushed lane by lane (the nodes one behind the other), in the
 *   CPU's order within a lane. Mortar bonds are coloured like the springs, and a brick gathers its
 *   contacts from the same positions;
 * - 32-bit floats (the CPU uses 64-bit).
 * So results differ slightly from the CPU's.
 *
 * run(dts, rolls, base) does a batch of steps (one recorded frame's worth) and resolves to the
 * state read back from the GPU, for the CPU's bookkeeping (telemetry, energies, frames).
 * Browser only: needs navigator.gpu (a secure context: https, localhost or file://). */
const CrashGPU = (() => {
  'use strict';
  const STEP_STRIDE = 256;   // uniform buffer offset alignment
  const STEP_SIZE = 80;      // the Step struct
  const WG = 64;             // workgroup size
  const CARWG = 256;         // and of the springs' workgroup when it takes a whole car (see out.solve)
  const PAIRS = 6;           // car-to-car contacts kept per node for friction
  const NODE_BRICKS = 4, BRICK_BRICKS = 12;   // contacts kept per node with bricks, and per brick with other bricks

  let devicePromise = null;
  // the GPU device, requested once; rejects with a readable message if there is none
  function init() {
    if (!devicePromise) devicePromise = (async () => {
      if (typeof navigator === 'undefined' || !navigator.gpu) throw new Error('this browser has no WebGPU');
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('no WebGPU adapter (GPU) available');
      const maxStorage = Math.min(16, adapter.limits.maxStorageBuffersPerShaderStage);
      const device = await adapter.requestDevice({ requiredLimits: { maxStorageBuffersPerShaderStage: maxStorage } });
      const info = adapter.info || {};
      device.lost.then((e) => { devicePromise = null; console.warn('WebGPU device lost:', e.message); });
      return { device, maxStorage, name: [info.vendor, info.architecture].filter(Boolean).join(' ') || 'GPU' };
    })().catch((e) => { devicePromise = null; throw e; });
    return devicePromise;
  }

  // Greedy colouring: each constraint takes the lowest colour not used by another at either node.
  function colour(ca, cb, n) {
    const nc = ca.length, col = new Uint8Array(nc), used = new Uint8Array(n * 64);
    let ncol = 0;
    for (let c = 0; c < nc; c++) {
      const a = ca[c] * 64, b = cb[c] * 64;
      let k = 0;
      while (used[a + k] || used[b + k]) k++;
      if (k >= 64) throw new Error('lattice needs more than 64 colours');
      col[c] = k; used[a + k] = 1; used[b + k] = 1;
      if (k + 1 > ncol) ncol = k + 1;
    }
    // constraint order on the GPU: by colour; ranges[k] = [offset, count]
    const order = new Int32Array(nc), counts = new Int32Array(ncol);
    for (let c = 0; c < nc; c++) counts[col[c]]++;
    const start = new Int32Array(ncol);
    for (let k = 1; k < ncol; k++) start[k] = start[k - 1] + counts[k - 1];
    const fill = start.slice();
    for (let c = 0; c < nc; c++) order[fill[col[c]]++] = c;
    return { ncol, order, ranges: Array.from({ length: ncol }, (_, k) => [start[k], counts[k]]) };
  }

  const f = (v) => { const s = String(+v); return /[.e]/.test(s) ? s : s + '.0'; };
  const STEP = 'struct Step { dt: f32, idx: u32, p0: u32, p1: u32, roll: array<vec4<f32>, 4> };\n@group(1) @binding(0) var<uniform> S: Step;\n';
  const store = (bindings) => bindings.map(([name, type, rw], i) => `@group(0) @binding(${i}) var<storage, ${rw ? 'read_write' : 'read'}> ${name}: ${type};`).join('\n') + '\n';

  const CON = 'struct Con { a: u32, b: u32, c0: f32, comp: f32, damp: f32, cey: f32, ck: f32, hard: f32 };\n';

  // The kernels, for this simulation's set-up (obstacle, honeycomb, several cars)
  function shaders(d) {
    const head = `const N: u32 = ${d.n}u;\nconst G: f32 = ${f(d.G)};\nconst R: f32 = ${f(d.r)};\nconst MAXSEP: f32 = ${f(d.MAX_SEPARATION)};\n` + STEP;
    const ob = d.obstacle, hc = d.honeycomb;
    const out = {};
    out.predict = head + store([['X', 'array<f32>', 1], ['P', 'array<f32>', 1], ['V', 'array<f32>', 1], ['A', 'array<f32>']]) + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let a = g.x;
  if (a >= N) { return; }
  let i = 3u * a;
  P[i] = X[i]; P[i + 1u] = X[i + 1u]; P[i + 2u] = X[i + 2u];
  V[i] = V[i] + A[i] * S.dt; V[i + 1u] = V[i + 1u] + (A[i + 1u] - G) * S.dt; V[i + 2u] = V[i + 2u] + A[i + 2u] * S.dt;
  X[i] = X[i] + V[i] * S.dt; X[i + 1u] = X[i + 1u] + V[i + 1u] * S.dt; X[i + 2u] = X[i + 2u] + V[i + 2u] * S.dt;
}`;
    // Constraint c on the positions in array A (a node's are at 3 * node - off), as physics.js solveSprings
    const spring = (A) => `
fn spring(c: u32, off: u32) {
  let k = C[c];
  let a3 = 3u * k.a - off; let b3 = 3u * k.b - off;
  let xa = vec3<f32>(${A}[a3], ${A}[a3 + 1u], ${A}[a3 + 2u]);
  let xb = vec3<f32>(${A}[b3], ${A}[b3 + 1u], ${A}[b3 + 2u]);
  let d = xb - xa;
  let len = length(d);
  if (len < 1e-9) { return; }
  let wa = NI[k.a].x; let wb = NI[k.b].x; let ws = wa + wb;
  let p3 = 3u * k.a; let q3 = 3u * k.b;
  let pa = vec3<f32>(P[p3], P[p3 + 1u], P[p3 + 2u]);
  let pb = vec3<f32>(P[q3], P[q3 + 1u], P[q3 + 2u]);
  // XPBD with damping (Macklin et al. 2016)
  let vp = dot(d, (xb - pb) - (xa - pa)) / len;
  let gamma = k.damp * k.comp / S.dt;
  let r0 = rest[c];
  let dl = -(len - r0 + gamma * vp) / ((1.0 + gamma) * ws + k.comp / (S.dt * S.dt));
  let s = dl / len;
  let na = xa - wa * s * d; let nb = xb + wb * s * d;
  ${A}[a3] = na.x; ${A}[a3 + 1u] = na.y; ${A}[a3 + 2u] = na.z;
  ${A}[b3] = nb.x; ${A}[b3 + 1u] = nb.y; ${A}[b3 + 2u] = nb.z;
  // plastic yield: the rest length follows the stretch beyond the yield strain
  let el = len + ws * dl - r0;
  let lim = k.cey * k.c0 * (1.0 + k.hard * plastic[c]);
  if (el > lim || el < -lim) {
    let nr = clamp(r0 + select(el + lim, el - lim, el > 0.0), MIN_RATIO * k.c0, MAX_RATIO * k.c0);
    let dr = abs(nr - r0);
    wp[c] = wp[c] + k.ck * (abs(el) - 0.5 * dr) * dr;
    plastic[c] = plastic[c] + dr / k.c0;
    rest[c] = nr;
  }
}`;
    const springStore = [['X', 'array<f32>', 1], ['P', 'array<f32>'], ['NI', 'array<vec4<f32>>'], ['C', 'array<Con>'], ['rest', 'array<f32>', 1], ['plastic', 'array<f32>', 1], ['wp', 'array<f32>', 1]];
    const RATIOS = `
const MIN_RATIO: f32 = ${f(d.MIN_RATIO)};
const MAX_RATIO: f32 = ${f(d.MAX_RATIO)};
`;
    // One dispatch per colour ...
    out.solve = STEP + RATIOS + CON + 'struct Range { off: u32, cnt: u32, pad0: u32, pad1: u32 };\n' + store(springStore) + spring('X') + `
@group(2) @binding(0) var<uniform> Rg: Range;
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x < Rg.cnt) { spring(Rg.off + g.x, 0u); }
}`;
    // ... or, for lattices that fit in a workgroup's own memory (every car's), one workgroup per car
    // that goes through the colours by itself: a barrier inside a workgroup takes a small part of the time
    // the GPU needs between two dispatches. The order is the same, so the results are too.
    // RG, per car: (first node, nodes), then every colour's (first constraint, constraints).
    if (d.fits) out.solve = STEP + RATIOS + CON + store([...springStore, ['RG', 'array<vec2<u32>>']]) + `
var<workgroup> Y: array<f32, ${3 * d.fits}>;` + spring('Y') + `
@compute @workgroup_size(${CARWG}) fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let at = w.x * ${d.ncol + 1}u; let car = RG[at]; let off = 3u * car.x;
  for (var i = li; i < 3u * car.y; i += ${CARWG}u) { Y[i] = X[off + i]; }
  workgroupBarrier();
  for (var c = 1u; c <= ${d.ncol}u; c++) {
    let r = RG[at + c];
    for (var i = li; i < r.y; i += ${CARWG}u) { spring(r.x + i, off); }
    workgroupBarrier();
  }
  for (var i = li; i < 3u * car.y; i += ${CARWG}u) { X[off + i] = Y[i]; }
}`;
    // the ground (and the rigid barrier): CT = (ground, barrier or honeycomb, surface) corrections
    const rigid = ob.kind === 'rigid' ? `
    if (x.x + R > 0.0 && x.y < ${f(ob.height)} && abs(x.z) < ${f(ob.halfWidth)}) {
      ct.y = x.x + R; x.x = -R;
      let imp = ct.y / (ni.x * S.dt);
      IMPS[2u * a] = IMPS[2u * a] + vec4<f32>(imp, imp * x.x, imp * x.y, imp * x.z);
      IMPS[2u * a + 1u].x = IMPS[2u * a + 1u].x + imp;
      FIRST[a] = min(FIRST[a], S.idx);
    }` : '';
    // the game modes' world (physics.js worldSDF): each shape is (x, z, cos, sin) at time 0, (half
    // length or radius, half width, height, flags: 1 a cylinder, 2 a roof) and (vx, vz) its speed
    const W = ob.kind === 'world' && ob.shapes.length ? ob.shapes : null;   // (an open street has none)
    const arr = (list) => `array<vec4<f32>, ${W.length}>(${list.map(v => `vec4<f32>(${v.map(f).join(', ')})`).join(', ')})`;
    const worldDecl = W ? `
const NS: u32 = ${W.length}u;
var<private> SA: array<vec4<f32>, ${W.length}> = ${arr(W.map(q => [q.x, q.z, q.c, q.s]))};
var<private> SB: array<vec4<f32>, ${W.length}> = ${arr(W.map(q => [q.hx, q.hz, q.height, (q.box ? 0 : 1) + (q.top ? 2 : 0)]))};
var<private> SC: array<vec4<f32>, ${W.length}> = ${arr(W.map(q => [q.vx || 0, q.vz || 0, 0, 0]))};
fn stime() -> f32 { return bitcast<f32>(S.p0); }
` : '';
    // uneven ground (physics.js groundUnder, groundHeight): hill gives the cell under (x, z) and the place
    // in it, tall its height, under the height and the normal (its y is 0 where the cell is level at 0:
    // the flat ground). A ground contact's normal goes in CT.y and CT.w, which such a world doesn't use.
    const gr = d.ground, HG = ['HG', 'array<f32>'];
    const hills = gr ? `
fn hill(x: vec3<f32>) -> vec3<f32> {
  let u = clamp((x.x - (${f(gr.x0)} - S.roll[0].z)) / ${f(gr.step)}, 0.0, ${f(gr.nx - 1)}); let w = clamp((x.z - (${f(gr.z0)} - S.roll[0].w)) / ${f(gr.step)}, 0.0, ${f(gr.nz - 1)});
  let i = min(floor(u), ${f(gr.nx - 2)}); let j = min(floor(w), ${f(gr.nz - 2)});
  return vec3<f32>(u - i, w - j, j * ${f(gr.nx)} + i);
}
fn corners(o: u32) -> vec4<f32> { return vec4<f32>(HG[o], HG[o + 1u], HG[o + ${gr.nx}u], HG[o + ${gr.nx + 1}u]); }
fn level(h: vec4<f32>, c: vec3<f32>) -> f32 { return mix(mix(h.x, h.y, c.x), mix(h.z, h.w, c.x), c.y); }
fn tall(x: vec3<f32>) -> f32 { let c = hill(x); return level(corners(u32(c.z)), c); }
fn under(x: vec3<f32>) -> vec4<f32> {
  let c = hill(x); let h = corners(u32(c.z));
  if (all(h == vec4<f32>(0.0))) { return vec4<f32>(0.0); }
  let gx = mix(h.y - h.x, h.w - h.z, c.y) / ${f(gr.step)}; let gz = mix(h.z - h.x, h.w - h.y, c.x) / ${f(gr.step)};
  return vec4<f32>(level(h, c), vec3<f32>(-gx, 1.0, -gz) / sqrt(1.0 + gx * gx + gz * gz));
}
` : '';
    out.ground = head + store([['X', 'array<f32>', 1], ['P', 'array<f32>'], ['NI', 'array<vec4<f32>>'], ['CT', 'array<vec4<f32>>', 1], ['IMPS', 'array<vec4<f32>>', 1], ['FIRST', 'array<u32>', 1], ...(gr ? [HG] : [])]) + hills + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let a = g.x;
  if (a >= N) { return; }
  let ni = NI[a];
  var ct = vec4<f32>(0.0);
  if ((u32(ni.z) & 1u) == 0u) {
    let i = 3u * a;
    var x = vec3<f32>(X[i], X[i + 1u], X[i + 2u]);
${gr ? `    let e = under(x);
    if (e.z > 0.0) {
      let pen = min(ni.y - (x.y - e.x) * e.z, MAXSEP * S.dt - dot(x - vec3<f32>(P[i], P[i + 1u], P[i + 2u]), e.yzw));
      if (pen > 0.0) { ct = vec4<f32>(pen, e.y, 0.0, e.w); x = x + pen * e.yzw; }
    } else ` : '    '}if (x.y < ni.y) { ct.x = ni.y - x.y; x.y = ni.y; }${rigid}
    X[i] = x.x; X[i + 1u] = x.y; X[i + 2u] = x.z;
  }
  CT[a] = ct;
}`;
    if (hc) out.honeycomb = head + `
const NL: u32 = ${hc.lanes}u;
const HH: f32 = ${f(hc.h)}; const NZC: u32 = ${hc.nzc}u; const NYC: u32 = ${hc.nyc}u; const HY0: f32 = ${f(hc.y0)};
const PADY: f32 = ${f(hc.padY)}; const PADZ: f32 = ${f(hc.padZ)}; const SIDE: f32 = ${f(ob.side)}; const ZEDGE: f32 = ${f(ob.zEdge)};
const SOLID: f32 = ${f(hc.solid)}; const MAIN_D: f32 = ${f(hc.mainDepth)}; const BUMP_D: f32 = ${f(hc.bumperDepth)};
const MAIN_S: f32 = ${f(hc.mainStress)}; const BUMP_S: f32 = ${f(hc.bumperStress)};
` + store([['X', 'array<f32>', 1], ['P', 'array<f32>'], ['NI', 'array<vec4<f32>>'], ['CT', 'array<vec4<f32>>', 1], ['IMPS', 'array<vec4<f32>>', 1], ['FIRST', 'array<u32>', 1],
      ['LN', 'array<u32>'], ['CD', 'array<vec2<f32>>', 1], ['CLAIM', 'array<atomic<u32>>', 1], ['WHC', 'array<f32>', 1]]) + `
fn stressOf(c: f32, dep: f32) -> f32 { if (c < BUMP_D && dep > MAIN_D + 1e-6) { return BUMP_S; } return MAIN_S; }
fn work(c0: f32, c1: f32, dep: f32) -> f32 {   // crushing a cell from c0 to c1 (J), as physics.js crushWork
  let b = select(0.0, BUMP_D, dep > MAIN_D + 1e-6);
  let inB = max(0.0, min(c1, b) - c0);
  return HH * HH * (inB * BUMP_S + ((c1 - c0) - inB) * MAIN_S);
}
// One thread per lane of nodes (the nodes one behind the other at the same height and side
// position, in the CPU's order), as physics.js honeycombContact; a cell is crushed by at most one
// node per step (CLAIM holds the step that claimed it).
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let lane = g.x;
  if (lane >= NL) { return; }
  for (var q = LN[lane]; q < LN[lane + 1u]; q++) {
    let a = LN[NL + 1u + q];
    let ni = NI[a]; let i3 = 3u * a;
    var x = vec3<f32>(X[i3], X[i3 + 1u], X[i3 + 2u]);
    let p = vec3<f32>(P[i3], P[i3 + 1u], P[i3 + 2u]);
    let w = -SIDE * (x.z - ZEDGE);
    let iz0 = max(0, i32(ceil((-w - PADZ) / HH - 0.5))); let iz1 = min(i32(NZC) - 1, i32(floor((-w + PADZ) / HH - 0.5)));
    let iy0 = max(0, i32(ceil((x.y - PADY - HY0) / HH - 0.5))); let iy1 = min(i32(NYC) - 1, i32(floor((x.y + PADY - HY0) / HH - 0.5)));
    if (iz0 > iz1 || iy0 > iy1) { continue; }
    var xf = 0.0; var cnt = 0.0; var cap = 0.0; var solid = false;
    for (var iy = iy0; iy <= iy1; iy++) {
      for (var iz = iz0; iz <= iz1; iz++) {
        let i = u32(iy) * NZC + u32(iz);
        let cd = CD[i];
        xf = xf + cd.x - cd.y; cnt = cnt + 1.0;
        if (cd.x >= cd.y - SOLID - 1e-9) { solid = true; }
        else if (atomicLoad(&CLAIM[i]) != S.idx) { cap = cap + stressOf(cd.x, cd.y) * HH * HH; }
      }
    }
    xf = xf / cnt;
    var pen = x.x + R - xf;
    if (pen <= 0.0) { continue; }
    pen = min(pen, max(0.0, x.x - p.x + MAXSEP * S.dt));
    if (pen <= 0.0) { continue; }
    let m = 1.0 / ni.x;
    let crush = !solid && m * pen > cap * S.dt * S.dt;
    var dx = pen;
    if (crush) { dx = cap * S.dt * S.dt / m; }
    x.x = x.x - dx;
    if (crush) {
      let front = x.x + R; let adv = max(0.0, x.x - p.x);
      for (var iy = iy0; iy <= iy1; iy++) {
        for (var iz = iz0; iz <= iz1; iz++) {
          let i = u32(iy) * NZC + u32(iz);
          if (atomicExchange(&CLAIM[i], S.idx) == S.idx) { continue; }
          let cd = CD[i];
          let c1 = min(min(cd.y - SOLID, front + cd.y), cd.x + adv);
          if (c1 > cd.x) { WHC[i] = WHC[i] + work(cd.x, c1, cd.y); CD[i] = vec2<f32>(c1, cd.y); }
        }
      }
    }
    var ct = CT[a]; ct.y = dx; CT[a] = ct;
    let imp = dx / (ni.x * S.dt);
    IMPS[2u * a] = IMPS[2u * a] + vec4<f32>(imp, imp * x.x, imp * x.y, imp * x.z);
    IMPS[2u * a + 1u].x = IMPS[2u * a + 1u].x + imp;
    FIRST[a] = min(FIRST[a], S.idx);
    X[i3] = x.x; X[i3 + 1u] = x.y; X[i3 + 2u] = x.z;
  }
}`;
    // the offset barrier's block, the pole or the world, as a signed distance (physics.js obstacleSDF):
    // (distance, nx, nz, the world shape's index); a world shape's normal also points up (rise) at a roof
    const rise = W && W.some(q => q.top) ? `fn rise(q: vec2<f32>) -> f32 { let h = 1.0 - dot(q, q); return select(0.0, sqrt(max(h, 0.0)), h > 1e-5); }\n` : `fn rise(q: vec2<f32>) -> f32 { return 0.0; }\n`;
    if (ob.kind === 'offset' || ob.kind === 'pole' || W) {
      const sdf = W ? worldDecl + `
fn sdf(x: vec3<f32>) -> vec4<f32> {
  let tt = stime();
  var best = 1e9; var bn = vec2<f32>(-1.0, 0.0); var bi = 0.0;
  for (var k = 0u; k < NS; k++) {
    let sa = SA[k]; let sb = SB[k]; let sc = SC[k];
    let up = x.y - sb.z; let roof = (u32(sb.w) & 2u) != 0u;
    if (up > 0.0 && !(roof && up < 0.5)) { continue; }
    let dx = x.x - ((sa.x - S.roll[0].z) + sc.x * tt); let dz = x.z - ((sa.y - S.roll[0].w) + sc.y * tt);
    var d: f32; var nn: vec2<f32>;
    if ((u32(sb.w) & 1u) != 0u) {
      let l = max(length(vec2<f32>(dx, dz)), 1e-9); d = l - sb.x; nn = vec2<f32>(dx / l, dz / l);
    } else {
      let u = dx * sa.z + dz * sa.w; let w = -dx * sa.w + dz * sa.z;
      let qu = abs(u) - sb.x; let qw = abs(w) - sb.y; let su = select(1.0, -1.0, u < 0.0); let sw = select(1.0, -1.0, w < 0.0);
      var nu: f32; var nw: f32;
      if (qu > 0.0 || qw > 0.0) { let ou = max(qu, 0.0); let ow = max(qw, 0.0); let l = max(length(vec2<f32>(ou, ow)), 1e-9); d = l; nu = su * ou / l; nw = sw * ow / l; }
      else if (qu > qw) { d = qu; nu = su; nw = 0.0; }
      else { d = qw; nu = 0.0; nw = sw; }
      nn = vec2<f32>(nu * sa.z - nw * sa.w, nu * sa.w + nw * sa.z);
      if (roof && up > 0.0) {
        if (d > 0.0) { let l = length(vec2<f32>(d, up)); nn = nn * (d / l); d = l; } else { d = up; nn = vec2<f32>(0.0); }
      } else if (roof && d < 0.0 && up > d) { d = up; nn = vec2<f32>(0.0); }
    }
    if (d < best) { best = d; bn = nn; bi = f32(k); }
  }
  return vec4<f32>(best, bn.x, bn.y, bi);
}` : ob.kind === 'pole' ? `
fn sdf(x: vec3<f32>) -> vec4<f32> {
  let dx = x.x - ${f(ob.x)}; let dz = x.z - ${f(ob.z)}; let d = max(length(vec2<f32>(dx, dz)), 1e-9);
  if (x.y > ${f(ob.height)}) { return vec4<f32>(1e9, dx / d, dz / d, 0.0); }
  return vec4<f32>(d - ${f(ob.r)}, dx / d, dz / d, 0.0);
}` : `
fn sdf(x: vec3<f32>) -> vec4<f32> {
  if (x.y > ${f(ob.height)}) { return vec4<f32>(1e9, -1.0, 0.0, 0.0); }
  let s = -(${f(ob.side)}); let w = s * (x.z - ${f(ob.zEdge)}); let rho = ${f(ob.edgeRadius)};
  var d: f32; var nx: f32; var nw: f32;
  if (x.x < rho && w > -rho) { let ex = x.x - rho; let ew = w + rho; let l = max(length(vec2<f32>(ex, ew)), 1e-9); d = l - rho; nx = ex / l; nw = ew / l; }
  else if (w > -rho) { d = w; nx = 0.0; nw = 1.0; }
  else if (x.x < rho || x.x < -w) { d = -x.x; nx = -1.0; nw = 0.0; }
  else { d = w; nx = 0.0; nw = 1.0; }
  if (-(${f(ob.width)}) - w > d) { d = -(${f(ob.width)}) - w; nx = 0.0; nw = -1.0; }
  return vec4<f32>(d, nx, s * nw, 0.0);
}`;
      out.surface = head + store([['X', 'array<f32>', 1], ['P', 'array<f32>'], ['NI', 'array<vec4<f32>>'], ['CT', 'array<vec4<f32>>', 1], ['NRM', 'array<vec4<f32>>', 1], ['IMPS', 'array<vec4<f32>>', 1], ['FIRST', 'array<u32>', 1], ...(gr ? [HG] : [])]) + rise + hills + sdf + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let a = g.x;
  if (a >= N) { return; }
  let ni = NI[a];
  if ((u32(ni.z) & 1u) != 0u) { return; }
  let i = 3u * a;
  var x = vec3<f32>(X[i], X[i + 1u], X[i + 2u]);
  let p = vec3<f32>(P[i], P[i + 1u], P[i + 2u]);
  let gq = sdf(${gr ? 'vec3<f32>(x.x, x.y - tall(x), x.z)' : 'x'});${gr ? '   // (heights are above the ground)' : ''}
  if (gq.x >= R) { return; }
  // cancel this step's approach (relative to a moving box), but never push the node out faster than MAXSEP
  ${W ? 'let sv = SC[u32(gq.w)].xy;' : 'let sv = vec2<f32>(0.0);'}
  let ny = rise(gq.yz);
  let pen = min(R - gq.x, max(0.0, -((x.x - p.x - sv.x * S.dt) * gq.y + (x.y - p.y) * ny + (x.z - p.z - sv.y * S.dt) * gq.z) + MAXSEP * S.dt));
  if (pen <= 0.0) { return; }
  x.x = x.x + pen * gq.y; x.y = x.y + pen * ny; x.z = x.z + pen * gq.z;
  var ct = CT[a]; ct.z = pen; CT[a] = ct;
  NRM[a] = vec4<f32>(gq.y, gq.z, sv.x, sv.y);
  let imp = pen / (ni.x * S.dt);
  IMPS[2u * a] = IMPS[2u * a] + vec4<f32>(imp, imp * x.x, imp * x.y, imp * x.z);
  IMPS[2u * a + 1u].x = IMPS[2u * a + 1u].x + ${ob.kind === 'offset' ? 'imp * max(0.0, -gq.y)' : 'imp'};${W ? `
  IMPS[2u * a + 1u].z = IMPS[2u * a + 1u].z + imp * dot(sv, gq.yz);   // the work a moving box does` : ''}
  FIRST[a] = min(FIRST[a], S.idx);
  X[i] = x.x; X[i + 1u] = x.y; X[i + 2u] = x.z;
}`;
    }
    // A node's new velocity: what predict gave it and what this step's corrections add. Rebuilt from
    // the positions alone, it would lose what 32 bits can't hold of a step's movement (a 0.1 ms step
    // of gravity is 1e-7 m).
    const speed = `V[i] = V[i] + (x.x - (p.x + V[i] * S.dt)) / S.dt; V[i + 1u] = V[i + 1u] + (x.y - (p.y + V[i + 1u] * S.dt)) / S.dt; V[i + 2u] = V[i + 2u] + (x.z - (p.z + V[i + 2u] * S.dt)) / S.dt;`;
    const multi = d.units > 1;
    if (multi) out.cars = head + `
const D: f32 = 2.0 * R;
const NODE_SEP: f32 = ${f(d.NODE_SEPARATION)};
const K: u32 = ${PAIRS}u;
var<workgroup> TX: array<vec4<f32>, ${WG}>;
var<workgroup> TP: array<vec4<f32>, ${WG}>;
` + store([['X', 'array<f32>'], ['P', 'array<f32>'], ['NI', 'array<vec4<f32>>'], ['DC', 'array<vec4<f32>>', 1], ['PR', 'array<vec4<f32>>', 1], ['IMPS', 'array<vec4<f32>>', 1], ['FIRST', 'array<u32>', 1]]) + `
// Car against car: each node against every node of the other cars (tiled through workgroup
// memory), its own share of each correction gathered from the same positions (physics.js
// carCarContacts does them one after the other). The contacts are kept for friction.
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>, @builtin(local_invocation_index) li: u32) {
  let a = g.x;
  let valid = a < N;
  var xa = vec3<f32>(0.0); var pa = vec3<f32>(0.0); var wa = 0.0; var ua = 0u; var ghostA = true;
  if (valid) {
    xa = vec3<f32>(X[3u * a], X[3u * a + 1u], X[3u * a + 2u]); pa = vec3<f32>(P[3u * a], P[3u * a + 1u], P[3u * a + 2u]);
    let ni = NI[a]; wa = ni.x; ua = u32(ni.z) >> 2u; ghostA = (u32(ni.z) & 1u) != 0u;
  }
  var dc = vec3<f32>(0.0); var np = 0u; var fimp = 0.0; var eimp = vec4<f32>(0.0); var first = 0xffffffffu;
  for (var base = 0u; base < N; base = base + ${WG}u) {
    let b = base + li;
    if (b < N) {
      TX[li] = vec4<f32>(X[3u * b], X[3u * b + 1u], X[3u * b + 2u], NI[b].x);
      TP[li] = vec4<f32>(P[3u * b], P[3u * b + 1u], P[3u * b + 2u], NI[b].z);
    } else { TP[li] = vec4<f32>(0.0, 0.0, 0.0, 1.0); }
    workgroupBarrier();
    if (valid && !ghostA) {
      for (var j = 0u; j < ${WG}u; j++) {
        let bb = base + j;
        if (bb >= N) { break; }
        let fl = u32(TP[j].w);
        if ((fl & 1u) != 0u || (fl >> 2u) == ua) { continue; }
        let xb = TX[j].xyz;
        let dv = xa - xb; let d2 = dot(dv, dv);
        if (d2 >= D * D || d2 < 1e-18) { continue; }
        let dl0 = sqrt(d2); let nrm = dv / dl0;
        let pen = min(D - dl0, max(0.0, -dot((xa - pa) - (xb - TP[j].xyz), nrm) + NODE_SEP * S.dt));
        if (pen <= 0.0) { continue; }
        let dl = pen / (wa + TX[j].w);
        dc = dc + wa * dl * nrm;
        if (np < K) { PR[2u * (a * K + np)] = vec4<f32>(bitcast<f32>(bb), dl, 0.0, 0.0); PR[2u * (a * K + np) + 1u] = vec4<f32>(nrm, 0.0); np = np + 1u; }
        let imp = dl / S.dt;   // the contact force times the step
        fimp = fimp + imp;
        if (ua < (fl >> 2u)) { let mid = 0.5 * (xa + xb); eimp = eimp + vec4<f32>(imp, imp * mid); }
        first = min(first, S.idx);
      }
    }
    workgroupBarrier();
  }
  if (valid) {
    DC[a] = vec4<f32>(dc, f32(np));
    if (!ghostA) {
      IMPS[2u * a] = IMPS[2u * a] + eimp;
      IMPS[2u * a + 1u].y = IMPS[2u * a + 1u].y + fimp;
      FIRST[a] = min(FIRST[a], first);
    }
  }
}`;
    // The energy friction turns into heat (physics.js substep step 5): the kinetic energy it takes
    // out, less what went into height and into the springs. mark keeps the positions before
    // friction; heat (over nodes) and heatC (over constraints) add up each one's share in Q.
    out.mark = head + store([['X', 'array<f32>'], ['XS', 'array<f32>', 1], ...(multi ? [['DC', 'array<vec4<f32>>']] : [])]) + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let a = g.x;
  if (a >= N) { return; }
  let i = 3u * a;
  let x = vec3<f32>(X[i], X[i + 1u], X[i + 2u])${multi ? ' + DC[a].xyz' : ''};
  XS[i] = x.x; XS[i + 1u] = x.y; XS[i + 2u] = x.z;
}`;
    out.heat = head + store([['X', 'array<f32>'], ['XS', 'array<f32>'], ['P', 'array<f32>'], ['NI', 'array<vec4<f32>>'], ['Q', 'array<f32>', 1]]) + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let a = g.x;
  if (a >= N) { return; }
  let i = 3u * a;
  let x = vec3<f32>(X[i], X[i + 1u], X[i + 2u]); let s = vec3<f32>(XS[i], XS[i + 1u], XS[i + 2u]);
  if (all(x == s)) { return; }
  let p = vec3<f32>(P[i], P[i + 1u], P[i + 2u]);
  Q[a] = Q[a] + (0.5 * dot(s - x, (s - p) + (x - p)) / (S.dt * S.dt) + ${f(d.G)} * (s.y - x.y)) / NI[a].x;
}`;
    out.heatC = head + CON + store([['X', 'array<f32>'], ['XS', 'array<f32>'], ['C', 'array<Con>'], ['rest', 'array<f32>'], ['Q', 'array<f32>', 1]]) + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let c = g.x;
  if (c >= ${d.nc}u) { return; }
  let k = C[c]; let i = 3u * k.a; let j = 3u * k.b;
  let xa = vec3<f32>(X[i], X[i + 1u], X[i + 2u]); let sa = vec3<f32>(XS[i], XS[i + 1u], XS[i + 2u]);
  let xb = vec3<f32>(X[j], X[j + 1u], X[j + 2u]); let sb = vec3<f32>(XS[j], XS[j + 1u], XS[j + 2u]);
  if (all(xa == sa) && all(xb == sb)) { return; }
  let ln = length(xb - xa) - rest[c]; let lo = length(sb - sa) - rest[c];
  Q[N + c] = Q[N + c] - 0.5 * k.ck * (ln - lo) * (ln + lo);
}`;
    // friction at the node's own contacts (physics.js frictionPass), then (one car) velocities
    const surfFr = out.surface ? `
    if (ct.z > 0.0) {
      let nn = NRM[a]; let nv = vec3<f32>(nn.x, rise(nn.xy), nn.y);
      var t = x - p - vec3<f32>(nn.z, 0.0, nn.w) * S.dt;
      t = t - dot(t, nv) * nv;
      let len = length(t); let lim = ${f(d.MU_WALL)} * ct.z;
      x = x - select(lim / len, 1.0, len <= lim) * t;
    }` : '';
    out.friction = head + (out.surface ? rise : '') + store([['X', 'array<f32>', 1], ['P', 'array<f32>'], ['V', 'array<f32>', 1], ['NI', 'array<vec4<f32>>'], ['CT', 'array<vec4<f32>>'],
      ...(out.surface ? [['NRM', 'array<vec4<f32>>']] : []), ...(multi ? [['DC', 'array<vec4<f32>>']] : [])]) + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let a = g.x;
  if (a >= N) { return; }
  let i = 3u * a;
  var x = vec3<f32>(X[i], X[i + 1u], X[i + 2u]);
  let p = vec3<f32>(P[i], P[i + 1u], P[i + 2u]);
  let ni = NI[a];
  let flags = u32(ni.z);${multi ? '\n  x = x + DC[a].xyz;' : ''}
  if ((flags & 1u) == 0u) {
    let ct = CT[a];
    ${gr ? `if (ct.x > 0.0 && (ct.y != 0.0 || ct.w != 0.0)) {   // a slope: the same along the ground's plane
      let nv = vec3<f32>(ct.y, sqrt(1.0 - ct.y * ct.y - ct.w * ct.w), ct.w);
      var t = x - p; t = t - dot(t, nv) * nv;
      if ((flags & 2u) != 0u) {
        let r = S.roll[flags >> 2u];
        let ax = normalize(vec3<f32>(r.x, 0.0, r.y) - (r.x * nv.x + r.y * nv.z) * nv); let bx = cross(nv, ax);
        x = x - clamp(dot(t, ax), -ni.w * ct.x, ni.w * ct.x) * ax - clamp(dot(t, bx), -${f(d.MU_LAT)} * ct.x, ${f(d.MU_LAT)} * ct.x) * bx;
      } else {
        let len = length(t); let lim = ${f(d.MU_BODY)} * ct.x;
        x = x - select(lim / len, 1.0, len <= lim) * t;
      }
    } else ` : ''}if (ct.x > 0.0) {
      let dx = x.x - p.x; let dz = x.z - p.z;
      if ((flags & 2u) != 0u) {   // a wheel: rolls along its car, grips sideways
        let r = S.roll[flags >> 2u];
        let fx = r.x; let fz = r.y; let lx = -fz; let lz = fx;
        let rf = clamp(dx * fx + dz * fz, -ni.w * ct.x, ni.w * ct.x);
        let rl = clamp(dx * lx + dz * lz, -${f(d.MU_LAT)} * ct.x, ${f(d.MU_LAT)} * ct.x);
        x.x = x.x - (rf * fx + rl * lx); x.z = x.z - (rf * fz + rl * lz);
      } else {
        let len = length(vec2<f32>(dx, dz)); let lim = ${f(d.MU_BODY)} * ct.x;
        let s = select(lim / len, 1.0, len <= lim);
        x.x = x.x - s * dx; x.z = x.z - s * dz;
      }
    }
    if (${gr ? 'false' : 'ct.y > 0.0'}) {
      let dy = x.y - p.y; let dz = x.z - p.z;
      let len = length(vec2<f32>(dy, dz)); let lim = ${f(d.MU_WALL)} * ct.y;
      let s = select(lim / len, 1.0, len <= lim);
      x.y = x.y - s * dy; x.z = x.z - s * dz;
    }${surfFr}
  }
  X[i] = x.x; X[i + 1u] = x.y; X[i + 2u] = x.z;${multi ? '' : `
  ` + speed}
}`;
    if (multi) {
      out.carFriction = head + `const K: u32 = ${PAIRS}u;\n` + store([['X', 'array<f32>'], ['P', 'array<f32>'], ['NI', 'array<vec4<f32>>'], ['DC', 'array<vec4<f32>>'], ['PR', 'array<vec4<f32>>'], ['D2', 'array<vec4<f32>>', 1]]) + `
// friction at the car-against-car contacts, each node's share from the same positions
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let a = g.x;
  if (a >= N) { return; }
  let xa = vec3<f32>(X[3u * a], X[3u * a + 1u], X[3u * a + 2u]); let pa = vec3<f32>(P[3u * a], P[3u * a + 1u], P[3u * a + 2u]);
  let wa = NI[a].x;
  var d2 = vec3<f32>(0.0);
  let np = u32(DC[a].w);
  for (var k = 0u; k < np; k++) {
    let e0 = PR[2u * (a * K + k)]; let nrm = PR[2u * (a * K + k) + 1u].xyz;
    let b = bitcast<u32>(e0.x);
    let xb = vec3<f32>(X[3u * b], X[3u * b + 1u], X[3u * b + 2u]); let pb = vec3<f32>(P[3u * b], P[3u * b + 1u], P[3u * b + 2u]);
    var t = (xa - pa) - (xb - pb);
    t = t - dot(t, nrm) * nrm;
    let len = length(t);
    if (len < 1e-12) { continue; }
    let lt = min(len / (wa + NI[b].x), ${f(d.MU_CAR)} * e0.y);
    d2 = d2 - wa * lt * (t / len);
  }
  D2[a] = vec4<f32>(d2, 0.0);
}`;
      out.finish = head + store([['X', 'array<f32>', 1], ['P', 'array<f32>'], ['V', 'array<f32>', 1], ['D2', 'array<vec4<f32>>']]) + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let a = g.x;
  if (a >= N) { return; }
  let i = 3u * a;
  let x = vec3<f32>(X[i], X[i + 1u], X[i + 2u]) + D2[a].xyz;
  let p = vec3<f32>(P[i], P[i + 1u], P[i + 2u]);
  X[i] = x.x; X[i + 1u] = x.y; X[i + 2u] = x.z;
  ${speed}
}`;
    }
    // The brick wall (physics.js): mortar bonds, bricks against the car's nodes, the ground and each
    // other, friction, and the pass that keeps contacts from separating faster than they came together.
    // A brick's place is kept as its displacement from where it was built (d) and its turn (q); c and a
    // are this step's corrections (shift, turn), which become velocity at the step's end. The nodes go
    // through their bricks one after the other, and each brick then gathers what its nodes and
    // neighbours do to it from the same positions (BN holds its new state meanwhile).
    const wl = d.wall;
    if (wl) {
      const BODY = head + `
const NB: u32 = ${wl.nb}u; const KN: u32 = ${NODE_BRICKS}u; const KB: u32 = ${BRICK_BRICKS}u; const KC: u32 = ${BRICK_BRICKS + 8}u;
const SR: f32 = ${f(wl.sphereR)}; const WAKE: f32 = ${f(wl.wakeForce)}; const MU_B: f32 = ${f(wl.muBrick)}; const MU_G: f32 = ${f(wl.muGround)};
struct Body { d: vec4<f32>, q: vec4<f32>, v: vec4<f32>, w: vec4<f32>, c: vec4<f32>, a: vec4<f32> };   // d.w: state (0 dormant, 1 awake, 2 asleep), v.w: time at rest, w.w: held up by mortar, c.w: how fast it hit the ground
struct Kind { c: vec4<f32>, h: vec4<f32>, i: vec4<f32> };   // centre as built and 1 / mass; half size and sphere offset; 1 / inertia and mass
struct Hit { n: vec4<f32>, r: vec4<f32>, s: vec4<f32>, j: vec4<f32> };   // normal and lambda; offset from the brick's centre and velocity before; the other brick's offset and its number + 1; impulse
fn rotd(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> { let t = 2.0 * cross(q.xyz, v); return q.w * t + cross(q.xyz, t); }   // how far turning by q moves v
fn rot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> { return v + rotd(q, v); }
fn unrot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> { return v + rotd(vec4<f32>(-q.xyz, q.w), v); }
fn invI(q: vec4<f32>, i: vec3<f32>, l: vec3<f32>) -> vec3<f32> { return rot(q, i * unrot(q, l)); }
fn ginv(q: vec4<f32>, k: Kind, r: vec3<f32>, n: vec3<f32>) -> f32 { let l = unrot(q, cross(r, n)); return k.c.w + dot(k.i.xyz * l, l); }
fn turn(q: vec4<f32>, a: vec3<f32>) -> vec4<f32> { return normalize(q + 0.5 * vec4<f32>(q.w * a + cross(a, q.xyz), -dot(a, q.xyz))); }
fn moved(b: Body, r: vec3<f32>) -> vec3<f32> { if (b.d.w != 1.0) { return vec3<f32>(0.0); } return b.v.xyz * S.dt + b.c.xyz + cross(b.w.xyz * S.dt + b.a.xyz, r); }   // this step's movement of a point
fn speed(b: Body, r: vec3<f32>) -> vec3<f32> { if (b.d.w != 1.0) { return vec3<f32>(0.0); } return b.v.xyz + cross(b.w.xyz, r); }
fn shift(b0: Body, k: Kind, p: vec3<f32>, l: vec3<f32>) -> Body {   // a positional impulse p with moment l
  var b = b0;
  let dc = p * k.c.w; let da = invI(b.q, k.i.xyz, l);
  b.d = vec4<f32>(b.d.xyz + dc, b.d.w); b.c = vec4<f32>(b.c.xyz + dc, b.c.w); b.a = vec4<f32>(b.a.xyz + da, 0.0); b.q = turn(b.q, da);
  return b;
}
fn woken(b0: Body) -> Body { var b = b0; b.d.w = 1.0; b.v = vec4<f32>(0.0); b.w = vec4<f32>(0.0, 0.0, 0.0, b.w.w); b.c = vec4<f32>(0.0, 0.0, 0.0, b.c.w); b.a = vec4<f32>(0.0); return b; }
`;
      const each = (n, body) => `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let b = g.x;
  if (b >= ${n}) { return; }${body}
}`;
      const Bw = ['B', 'array<Body>', 1], Br = ['B', 'array<Body>'], KD = ['KD', 'array<Kind>'], BN = ['BN', 'array<Body>', 1], BNr = ['BN', 'array<Body>'];
      const NX = ['NX', 'array<u32>', 1], NXr = ['NX', 'array<u32>'], NH = ['NH', 'array<Hit>', 1], NHr = ['NH', 'array<Hit>'], BH = ['BH', 'array<Hit>', 1], BHr = ['BH', 'array<Hit>'];
      const XRW = ['X', 'array<f32>', 1], PR = ['P', 'array<f32>'], NIR = ['NI', 'array<vec4<f32>>'];
      out.brickPredict = BODY + store([Bw, KD]) + each('NB', `
  var q = B[b];
  if (S.p1 == 1u) { q.c.w = 0.0; }
  q.c = vec4<f32>(0.0, 0.0, 0.0, q.c.w); q.a = vec4<f32>(0.0);
  if (q.d.w == 1.0) {
    let k = KD[b]; let l = unrot(q.q, q.w.xyz);
    q.v.y = q.v.y - G * S.dt;
    q.d = vec4<f32>(q.d.xyz + q.v.xyz * S.dt, 1.0);
    q.w = vec4<f32>(rot(q.q, l - S.dt * k.i.xyz * cross(l, l / k.i.xyz)), q.w.w);
    q.q = turn(q.q, q.w.xyz * S.dt);
  }
  B[b] = q;`);
      out.bonds = BODY + `struct Range { off: u32, cnt: u32, pad0: u32, pad1: u32 };
@group(2) @binding(0) var<uniform> RG: Range;
struct Bond { ra: vec4<f32>, rb: vec4<f32>, n: vec4<f32>, a: u32, b: u32, p0: u32, p1: u32 };   // n.w: strength
` + store([Bw, KD, ['BD', 'array<Bond>'], ['BR', 'array<vec4<f32>>', 1]]) + `
@compute @workgroup_size(${WG}) fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= RG.cnt) { return; }
  let i = RG.off + g.x;
  if (BR[i].x != 0.0) { return; }
  let k = BD[i]; var A = B[k.a]; let two = k.b < NB; var C: Body;
  if (two) { C = B[k.b]; }
  let wA = A.d.w == 1.0; let wC = two && C.d.w == 1.0;
  if (!wA && !wC) { return; }
  let ra = rot(A.q, k.ra.xyz);
  var e = A.d.xyz + rotd(A.q, k.ra.xyz); var rb = vec3<f32>(0.0);
  if (two) { rb = rot(C.q, k.rb.xyz); e = e - C.d.xyz - rotd(C.q, k.rb.xyz); }
  let L = length(e);
  if (L < 1e-10) { return; }
  let n = e / L; var w = 0.0;
  if (wA) { w = ginv(A.q, KD[k.a], ra, n); }
  if (wC) { w = w + ginv(C.q, KD[k.b], rb, n); }
  let dl = -L / (w + ${f(wl.compliance)} / (S.dt * S.dt));
  let F = -dl / (S.dt * S.dt);
  let fn1 = -F * dot(n, rot(A.q, k.n.xyz)); let fs = sqrt(max(0.0, F * F - fn1 * fn1));
  let ratio = select(fs / (k.n.w - ${f(wl.bondFriction)} * fn1), length(vec2<f32>(fn1, fs)) / k.n.w, fn1 > 0.0);
  if (ratio > 1.0) { BR[i] = vec4<f32>(1.0, F, L, 0.0); return; }
  if (wA) { A = shift(A, KD[k.a], dl * n, cross(ra, dl * n)); } else if (ratio > 0.4) { A = woken(A); }
  B[k.a] = A;
  if (two) {
    if (wC) { C = shift(C, KD[k.b], -dl * n, cross(rb, -dl * n)); } else if (ratio > 0.4) { C = woken(C); }
    B[k.b] = C;
  }
}`;
      // a lattice node against the bricks near it (physics.js substep step 4)
      out.nodeBrick = BODY + store([XRW, PR, NIR, Br, KD, NX, NH, ['V', 'array<f32>'], ['IMPS', 'array<vec4<f32>>', 1], ['FIRST', 'array<u32>', 1]]) + each('N', `
  for (var s = 0u; s < KN; s++) { NX[b * KN + s] = 0u; }
  let ni = NI[b];
  if ((u32(ni.z) & 1u) != 0u) { return; }
  let i = 3u * b;
  var x = vec3<f32>(X[i], X[i + 1u], X[i + 2u]); let p = vec3<f32>(P[i], P[i + 1u], P[i + 2u]); let v = vec3<f32>(V[i], V[i + 1u], V[i + 2u]);
  var np = 0u;
  for (var o = 0u; o < NB; o++) {
    let at = x - KD[o].c.xyz - B[o].d.xyz;
    if (dot(at, at) > (R + 0.26) * (R + 0.26)) { continue; }
    let q = B[o]; let k = KD[o]; let l = unrot(q.q, at); let h = k.h.xyz;
    var c = clamp(l, -h, h); let e = l - c; let d2 = dot(e, e);
    var nl = vec3<f32>(0.0); var pen: f32;
    if (d2 > 1e-12) {
      if (d2 >= R * R) { continue; }
      let dd = sqrt(d2); nl = e / dd; pen = R - dd;
    } else {
      let fr = h - abs(l);
      if (fr.x <= fr.y && fr.x <= fr.z) { nl.x = select(1.0, -1.0, l.x < 0.0); pen = fr.x + R; c.x = nl.x * h.x; }
      else if (fr.y <= fr.z) { nl.y = select(1.0, -1.0, l.y < 0.0); pen = fr.y + R; c.y = nl.y * h.y; }
      else { nl.z = select(1.0, -1.0, l.z < 0.0); pen = fr.z + R; c.z = nl.z * h.z; }
    }
    let n = rot(q.q, nl); let r = rot(q.q, c);
    pen = min(pen, max(0.0, MAXSEP * S.dt - dot(x - p - moved(q, r), n)));
    if (pen <= 0.0) { continue; }
    let dl = pen / (ni.x + ginv(q.q, k, r, n));   // (a brick at rest gives way too: this contact wakes it)
    x = x + ni.x * dl * n;
    if (np < KN) {
      NX[b * KN + np] = o + 1u;
      NH[b * KN + np] = Hit(vec4<f32>(n, dl), vec4<f32>(r, dot(v - speed(q, r), n)), vec4<f32>(0.0), vec4<f32>(-dl * n, 0.0)); np++;
    }
    let imp = dl / S.dt;
    IMPS[2u * b] = IMPS[2u * b] + vec4<f32>(imp, imp * x);
    IMPS[2u * b + 1u].x = IMPS[2u * b + 1u].x + imp * max(0.0, -n.x);
    FIRST[b] = min(FIRST[b], S.idx);
  }
  X[i] = x.x; X[i + 1u] = x.y; X[i + 2u] = x.z;`);
      // what the nodes push a brick by: the sum of their impulses (NH.j) and its moment
      const gather = `
  var p = vec3<f32>(0.0); var l = vec3<f32>(0.0); var top = 0.0;
  for (var s = 0u; s < N * KN; s++) {
    if (NX[s] != b + 1u) { continue; }
    let j = NH[s].j.xyz; p = p + j; l = l + cross(NH[s].r.xyz, j); top = max(top, NH[s].n.w);
  }`;
      out.brickNodes = BODY + store([Bw, KD, NXr, NHr]) + each('NB', gather + `
  if (top == 0.0) { return; }
  var q = B[b];
  if (q.d.w != 1.0) { if (q.d.w == 2.0 && top <= 30.0 * S.dt * S.dt) { return; } q = woken(q); }
  B[b] = shift(q, KD[b], p, l);`);
      // bricks against each other (two spheres along each) and the ground (their corners): physics.js brickContacts
      out.brickContacts = BODY + store([Br, KD, BN, BH]) + each('NB', `
  var q = B[b]; let q0 = q; let k = KD[b]; let up = q.d.w == 1.0; let me = k.c.xyz + q.d.xyz;
  for (var s = 0u; s < KC; s++) { BH[b * KC + s].n.w = 0.0; }
  var np = 0u; var p = vec3<f32>(0.0); var l = vec3<f32>(0.0); var wake = false;
  for (var o = 0u; o < NB; o++) {
    if (o == b || (!up && B[o].d.w != 1.0)) { continue; }
    let at = me - KD[o].c.xyz - B[o].d.xyz;
    if (dot(at, at) > 0.42 * 0.42) { continue; }
    let e = B[o]; let ke = KD[o]; let eUp = e.d.w == 1.0;
    for (var s = 0u; s < select(1u, 2u, k.h.w > 0.0); s++) {
      let rs = rot(q0.q, vec3<f32>(0.0, 0.0, select(-k.h.w, k.h.w, s == 1u)));
      for (var u = 0u; u < select(1u, 2u, ke.h.w > 0.0); u++) {
        let ru = rot(e.q, vec3<f32>(0.0, 0.0, select(-ke.h.w, ke.h.w, u == 1u)));
        let dv = at + rs - ru; let d2 = dot(dv, dv);
        if (d2 >= 4.0 * SR * SR || d2 < 1e-12) { continue; }
        let dd = sqrt(d2); let n = dv / dd; let r1 = rs - 0.5 * dv; let r2 = ru + 0.5 * dv;
        let pen = min(2.0 * SR - dd, max(0.0, MAXSEP * S.dt - dot(moved(q0, r1) - moved(e, r2), n)));
        if (pen <= 0.0) { continue; }
        var w = 0.0;
        if (up) { w = ginv(q0.q, k, r1, n); }
        if (eUp) { w = w + ginv(e.q, ke, r2, n); }
        let dl = pen / w;
        if (!up) { wake = wake || dl > WAKE * S.dt * S.dt; continue; }
        p = p + dl * n; l = l + cross(r1, dl * n);
        if (np < KB) { BH[b * KC + 8u + np] = Hit(vec4<f32>(n, dl), vec4<f32>(r1, dot(speed(q0, r1) - speed(e, r2), n)), vec4<f32>(r2, f32(o + 1u)), vec4<f32>(0.0)); np++; }
      }
    }
  }
  if (up) {
    q = shift(q, k, p, l);
    let vy = q.v.y + q.c.y / S.dt;
    for (var c = 0u; c < 8u; c++) {
      let r = rot(q.q, k.h.xyz * vec3<f32>(select(-1.0, 1.0, (c & 1u) != 0u), select(-1.0, 1.0, (c & 2u) != 0u), select(-1.0, 1.0, (c & 4u) != 0u)));
      let y = k.c.y + q.d.y + r.y;
      if (y >= 0.0) { continue; }
      q.c.w = max(q.c.w, -vy);
      let pen = min(-y, max(0.0, MAXSEP * S.dt - moved(q, r).y));
      if (pen <= 0.0) { continue; }
      let n = vec3<f32>(0.0, 1.0, 0.0); let dl = pen / ginv(q.q, k, r, n);
      BH[b * KC + c] = Hit(vec4<f32>(n, dl), vec4<f32>(r, speed(q, r).y), vec4<f32>(0.0), vec4<f32>(0.0));
      q = shift(q, k, dl * n, cross(r, dl * n));
    }
  } else if (wake) { q = woken(q); }
  BN[b] = q;`);
      out.brickTake = BODY + store([Bw, BNr]) + each('NB', `
  B[b] = BN[b];`);
      out.nodeBrickFriction = BODY + store([XRW, PR, NIR, Br, KD, NXr, NH]) + each('N', `
  let i = 3u * b; let wn = NI[b].x;
  var x = vec3<f32>(X[i], X[i + 1u], X[i + 2u]); let p = vec3<f32>(P[i], P[i + 1u], P[i + 2u]);
  for (var s = b * KN; s < b * KN + KN; s++) {
    if (NX[s] == 0u) { break; }
    let o = NX[s] - 1u; let q = B[o]; let h = NH[s]; let r = h.r.xyz;
    var t = x - p - moved(q, r); t = t - dot(t, h.n.xyz) * h.n.xyz;
    let len = length(t);
    var j = vec3<f32>(0.0);
    if (len >= 1e-12) {
      t = t / len; var wb = 0.0;
      if (q.d.w == 1.0) { wb = ginv(q.q, KD[o], r, t); }
      j = min(len / (wn + wb), MU_B * h.n.w) * t;
      x = x - wn * j;
    }
    NH[s].j = vec4<f32>(j, 0.0);
  }
  X[i] = x.x; X[i + 1u] = x.y; X[i + 2u] = x.z;`);
      out.brickFriction = BODY + store([Br, KD, BN, BHr, NXr, NHr, ['WB', 'array<f32>', 1]]) + `
fn ke(q: Body, k: Kind) -> f32 { let v = q.v.xyz + q.c.xyz / S.dt; let w = unrot(q.q, q.w.xyz + q.a.xyz / S.dt); return 0.5 * (k.i.w * dot(v, v) + dot(w, w / k.i.xyz)); }` + each('NB', `
  var q = B[b]; let q0 = q; let k = KD[b];
  if (q.d.w != 1.0) { BN[b] = q; return; }` + gather + `
  for (var s = b * KC + 8u; s < b * KC + KC; s++) {
    let h = BH[s];
    if (h.n.w == 0.0) { break; }
    let o = u32(h.s.w) - 1u; let e = B[o];
    var t = moved(q0, h.r.xyz) - moved(e, h.s.xyz); t = t - dot(t, h.n.xyz) * h.n.xyz;
    let len = length(t);
    if (len < 1e-12) { continue; }
    t = t / len; var w = ginv(q0.q, k, h.r.xyz, t);
    if (e.d.w == 1.0) { w = w + ginv(e.q, KD[o], h.s.xyz, t); }
    let j = -min(len / w, MU_B * h.n.w) * t;
    p = p + j; l = l + cross(h.r.xyz, j);
  }
  q = shift(q, k, p, l);
  for (var s = b * KC; s < b * KC + 8u; s++) {
    let h = BH[s];
    if (h.n.w == 0.0) { continue; }
    let m = moved(q, h.r.xyz); var t = vec3<f32>(m.x, 0.0, m.z); let len = length(t);
    if (len < 1e-12) { continue; }
    t = t / len;
    let j = -min(len / ginv(q.q, k, h.r.xyz, t), MU_G * h.n.w) * t;
    q = shift(q, k, j, cross(h.r.xyz, j));
  }
  WB[b] = WB[b] + ke(q0, k) - ke(q, k) + k.i.w * G * (q0.d.y - q.d.y);
  BN[b] = q;`);
      // ... the energy friction put into the mortar's stretch
      out.bondHeat = BODY + `struct Bond { ra: vec4<f32>, rb: vec4<f32>, n: vec4<f32>, a: u32, b: u32, p0: u32, p1: u32 };
` + store([Br, BNr, ['BD', 'array<Bond>'], ['BR', 'array<vec4<f32>>'], ['WB', 'array<f32>', 1]]) + `
fn gap(A: Body, C: Body, k: Bond) -> vec3<f32> { let e = A.d.xyz + rotd(A.q, k.ra.xyz); if (k.b >= NB) { return e; } return e - C.d.xyz - rotd(C.q, k.rb.xyz); }` + each(wl.bond.n + 'u', `
  if (BR[b].x != 0.0) { return; }
  let k = BD[b]; let o = min(k.b, NB - 1u);
  if (B[k.a].d.w != 1.0 && !(k.b < NB && B[o].d.w == 1.0)) { return; }
  let e0 = gap(B[k.a], B[o], k); let e1 = gap(BN[k.a], BN[o], k);
  WB[NB + b] = WB[NB + b] + 0.5 * dot(e0 - e1, e0 + e1) / ${f(wl.compliance)};`);
      out.brickSpeed = BODY + store([Bw, BNr]) + each('NB', `
  var q = BN[b];
  if (q.d.w == 1.0) { q.v = vec4<f32>(q.v.xyz + q.c.xyz / S.dt, q.v.w); q.w = vec4<f32>(q.w.xyz + q.a.xyz / S.dt, q.w.w); }
  B[b] = q;`);
      out.nodeBrickBounce = BODY + store([['V', 'array<f32>', 1], NIR, Br, KD, NXr, NH]) + each('N', `
  let i = 3u * b; let wn = NI[b].x;
  var v = vec3<f32>(V[i], V[i + 1u], V[i + 2u]);
  for (var s = b * KN; s < b * KN + KN; s++) {
    if (NX[s] == 0u) { break; }
    let o = NX[s] - 1u; let q = B[o]; let h = NH[s]; let n = h.n.xyz;
    let vn = dot(v - speed(q, h.r.xyz), n); let to = max(0.0, h.r.w);
    var j = 0.0;
    if (vn > to + 1e-6) {
      var wb = 0.0;
      if (q.d.w == 1.0) { wb = ginv(q.q, KD[o], h.r.xyz, n); }
      j = (to - vn) / (wn + wb);
      v = v + wn * j * n;
    }
    NH[s].j = vec4<f32>(-j * n, 0.0);
  }
  V[i] = v.x; V[i + 1u] = v.y; V[i + 2u] = v.z;`);
      out.brickBounce = BODY + store([Br, KD, BN, BHr, NXr, NHr]) + each('NB', `
  var q = B[b]; let k = KD[b];
  if (q.d.w != 1.0) { BN[b] = q; return; }` + gather + `
  for (var s = b * KC + 8u; s < b * KC + KC; s++) {
    let h = BH[s]; let n = h.n.xyz;
    if (h.n.w == 0.0) { break; }
    let o = u32(h.s.w) - 1u; let e = B[o];
    let vn = dot(speed(q, h.r.xyz) - speed(e, h.s.xyz), n); let to = max(0.0, h.r.w);
    if (vn <= to + 1e-6) { continue; }
    var w = ginv(q.q, k, h.r.xyz, n);
    if (e.d.w == 1.0) { w = w + ginv(e.q, KD[o], h.s.xyz, n); }
    let j = (to - vn) / w * n;
    p = p + j; l = l + cross(h.r.xyz, j);
  }
  q.v = vec4<f32>(q.v.xyz + p * k.c.w, q.v.w); q.w = vec4<f32>(q.w.xyz + invI(q.q, k.i.xyz, l), q.w.w);
  for (var s = b * KC; s < b * KC + 8u; s++) {
    let h = BH[s]; let n = h.n.xyz;
    if (h.n.w == 0.0) { continue; }
    let vn = speed(q, h.r.xyz).y; let to = max(0.0, h.r.w);
    if (vn <= to + 1e-6) { continue; }
    let j = (to - vn) / ginv(q.q, k, h.r.xyz, n) * n;
    q.v = vec4<f32>(q.v.xyz + j * k.c.w, q.v.w); q.w = vec4<f32>(q.w.xyz + invI(q.q, k.i.xyz, cross(h.r.xyz, j)), q.w.w);
  }
  q.v.w = select(0.0, q.v.w + S.dt, dot(q.v.xyz, q.v.xyz) < 0.0064 && dot(q.w.xyz, q.w.xyz) < 0.25);
  if (q.v.w > 0.15) { q.d.w = select(2.0, 0.0, q.w.w == 1.0); q.v = vec4<f32>(0.0); q.w = vec4<f32>(0.0, 0.0, 0.0, q.w.w); }
  BN[b] = q;`);
    }
    return out;
  }

  /* d: { n, nc, X, V, W (inverse masses), floor (ground height per node: the tyre radius for wheel
   *      nodes), ghost, wheel (0/1 per node), muRoll, unitOf, units (count), ca, cb, rest, c0, comp,
   *      damp, cey, chard, ck, r (node radius), G, MU_BODY, MU_WALL, MU_LAT, MU_CAR, MIN_RATIO, MAX_RATIO,
   *      MAX_SEPARATION, NODE_SEPARATION,
   *      obstacle: { kind: 'rigid' (height, halfWidth) | 'offset' (side, zEdge, width, height,
   *                  edgeRadius) | 'pole' (x, z, r, height) | 'world' (shapes: physics.js buildWorld's,
   *                  at time 0) | 'none' },
   *      ground: null or the world's uneven ground, { x0, z0, step, nx, nz, h } (physics.js groundHeight),
   *      honeycomb: null or { h, nzc, nyc, y0, depth, crush, padY, padZ, solid, mainDepth,
   *                  bumperDepth, mainStress, bumperStress, ijk (the nodes' lattice indices), ny, nz },
   *      wall: null or { nb, center, half, mass, invI, bond (physics.js buildWall's), state, held (0/1 per
   *                  brick), compliance, bondFriction, sphereR, wakeForce, muBrick, muGround },
   *      maxSteps } */
  function lattice(gpu, d) {
    const dev = gpu.device, n = d.n, nc = d.nc, maxSteps = d.maxSteps || 256, multi = d.units > 1;
    if (d.units > 4) throw new Error('the GPU solver takes at most 4 vehicles');
    if (d.honeycomb && multi) throw new Error('the GPU solver has no honeycomb with several vehicles');
    if (d.honeycomb && gpu.maxStorage < 10) throw new Error('this GPU allows too few storage buffers for the honeycomb face');
    if (d.wall && multi) throw new Error('the GPU solver has no brick wall with several vehicles');
    if (d.wall && gpu.maxStorage < 10) throw new Error('this GPU allows too few storage buffers for the brick wall');
    const C = colour(d.ca, d.cb, n);
    const SU = GPUBufferUsage.STORAGE, CD = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC;
    const buf = (bytes, usage) => dev.createBuffer({ size: Math.max(16, Math.ceil(bytes / 16) * 16), usage });
    const put = (b, arr) => dev.queue.writeBuffer(b, 0, arr);
    const B = {};
    // node state and properties
    B.X = buf(12 * n, SU | CD | CS); B.P = buf(12 * n, SU | CD); B.V = buf(12 * n, SU | CD | CS);
    B.NI = buf(16 * n, SU | CD); B.CT = buf(16 * n, SU); B.IMPS = buf(32 * n, SU | CD | CS); B.FIRST = buf(4 * n, SU | CD | CS);
    // Among a street's obstacles, far from (0, 0), the positions are kept from a point (whole metres)
    // that goes along with the cars: 32 bits hold 300 m only to 0.03 mm, which is 0.3 m/s in a step.
    const org = [0, 0];
    function centre(X) {   // X: positions from org; true if org has moved (X with it)
      if (d.obstacle.kind !== 'world') return false;
      let x = 0, z = 0;
      for (let a = 0; a < n; a++) { x += X[3 * a]; z += X[3 * a + 2]; }
      x = Math.round(x / n); z = Math.round(z / n);
      if (!x && !z) return false;
      for (let a = 0; a < n; a++) { X[3 * a] -= x; X[3 * a + 2] -= z; }
      org[0] += x; org[1] += z;
      return true;
    }
    const x0 = Float64Array.from(d.X); centre(x0);
    put(B.X, Float32Array.from(x0)); put(B.P, Float32Array.from(x0)); put(B.V, Float32Array.from(d.V));
    const ni = new Float32Array(4 * n);
    function putNodes(q) {   // q: W, floor, wheel and muRoll per node, as in d
      let same = true;
      const set = (i, v) => { v = Math.fround(v); if (ni[i] !== v) { ni[i] = v; same = false; } };
      for (let a = 0; a < n; a++) {
        set(4 * a, q.W[a]); set(4 * a + 1, q.floor[a]);
        set(4 * a + 2, (d.ghost[a] ? 1 : 0) + (q.wheel[a] ? 2 : 0) + 4 * (d.unitOf ? d.unitOf[a] : 0));
        set(4 * a + 3, q.muRoll[a]);
      }
      if (!same) put(B.NI, ni);
    }
    putNodes(d);
    const noFirst = new Uint32Array(n).fill(0xffffffff), zerosI = new Float32Array(8 * n);
    put(B.FIRST, noFirst);
    if (d.ground) { B.HG = buf(4 * d.ground.h.length, SU | CD); put(B.HG, Float32Array.from(d.ground.h)); }
    if (d.obstacle.kind === 'offset' || d.obstacle.kind === 'pole' || (d.obstacle.kind === 'world' && d.obstacle.shapes.length)) B.NRM = buf(16 * n, SU);
    B.A = buf(12 * n, SU | CD);
    B.XS = buf(12 * n, SU); B.Q = buf(4 * (n + nc), SU | CD | CS);
    const zerosQ = new Float32Array(n + nc);
    if (multi) { B.DC = buf(16 * n, SU); B.PR = buf(32 * PAIRS * n, SU); B.D2 = buf(16 * n, SU); }
    // the honeycomb: lanes of nodes (same lattice row and column, front to back as the CPU visits
    // them), and its cells (crush, depth), claims and crush work
    const H = d.honeycomb;
    let nCells = 0, zerosW = null;
    if (H) {
      const lanes = new Map();
      for (let a = 0; a < n; a++) {
        if (d.ghost[a]) continue;
        const key = H.ijk[3 * a + 1] * H.nz + H.ijk[3 * a + 2];
        if (!lanes.has(key)) lanes.set(key, []);
        lanes.get(key).push(a);
      }
      const L = [...lanes.values()], ln = new Uint32Array(L.length + 1 + n);
      let q = 0;
      L.forEach((list, i) => { ln[i] = q; for (const a of list) ln[L.length + 1 + q++] = a; });
      ln[L.length] = q;
      H.lanes = L.length;
      nCells = H.nzc * H.nyc;
      B.LN = buf(4 * ln.length, SU | CD); put(B.LN, ln);
      const cd = new Float32Array(2 * nCells);
      for (let i = 0; i < nCells; i++) { cd[2 * i] = H.crush[i]; cd[2 * i + 1] = H.depth[i]; }
      B.CD = buf(8 * nCells, SU | CD | CS); put(B.CD, cd);
      B.CLAIM = buf(4 * nCells, SU | CD); put(B.CLAIM, new Uint32Array(nCells).fill(0xffffffff));
      B.WHC = buf(4 * nCells, SU | CD | CS);
      zerosW = new Float32Array(nCells);
    }
    // the brick wall: its bricks (state, and what doesn't change), contacts, and mortar bonds in colour order
    const WL = d.wall;
    let bonds = null, zerosB = null;
    if (WL) {
      const nb = WL.nb, bo = WL.bond;
      bonds = colour(bo.a, Int32Array.from(bo.b, (b, k) => b < 0 ? nb + k : b), nb + bo.n);
      B.body = buf(96 * nb, SU | CD | CS); B.next = buf(96 * nb, SU);
      B.NX = buf(4 * NODE_BRICKS * n, SU); B.NH = buf(64 * NODE_BRICKS * n, SU); B.BH = buf(64 * (BRICK_BRICKS + 8) * nb, SU);
      B.BR = buf(16 * bo.n, SU | CS); B.WB = buf(4 * (nb + bo.n), SU | CD | CS);
      zerosB = new Float32Array(nb + bo.n);
      const kind = new Float32Array(12 * nb);
      for (let b = 0; b < nb; b++) {
        const h = WL.half.subarray(3 * b, 3 * b + 3);
        kind.set(WL.center.subarray(3 * b, 3 * b + 3), 12 * b); kind[12 * b + 3] = 1 / WL.mass[b];
        kind.set(h, 12 * b + 4); kind[12 * b + 7] = h[2] - h[1] > 0.01 ? h[2] - h[1] : 0;
        kind.set(WL.invI.subarray(3 * b, 3 * b + 3), 12 * b + 8); kind[12 * b + 11] = WL.mass[b];
      }
      B.KD = buf(48 * nb, SU | CD); put(B.KD, kind);
      const bd = new ArrayBuffer(64 * bo.n), bu = new Uint32Array(bd), bf = new Float32Array(bd);
      for (let j = 0; j < bo.n; j++) {
        const k = bonds.order[j], o = 16 * j;
        bf.set(bo.ra.subarray(3 * k, 3 * k + 3), o); bf.set(bo.rb.subarray(3 * k, 3 * k + 3), o + 4);
        bf.set(bo.normal.subarray(3 * k, 3 * k + 3), o + 8); bf[o + 11] = bo.strength[k];
        bu[o + 12] = bo.a[k]; bu[o + 13] = bo.b[k] < 0 ? 0xffffffff : bo.b[k];
      }
      B.BD = buf(64 * bo.n, SU | CD); put(B.BD, bd);
      B.bondRange = dev.createBuffer({ size: STEP_STRIDE * bonds.ncol, usage: GPUBufferUsage.UNIFORM | CD });
      const br = new Uint32Array(bonds.ncol * STEP_STRIDE / 4);
      bonds.ranges.forEach((r, k) => br.set(r, k * STEP_STRIDE / 4));
      put(B.bondRange, br);
    }
    // the bricks' state from the CPU: place, turn (xyzw), velocity and spin, state, time at rest, held by mortar
    function bricks(q) {
      const s = new Float32Array(24 * WL.nb);
      for (let b = 0; b < WL.nb; b++) {
        const o = 24 * b;
        for (let e = 0; e < 3; e++) { s[o + e] = q.c[3 * b + e] - WL.center[3 * b + e]; s[o + 8 + e] = q.v[3 * b + e]; s[o + 12 + e] = q.w[3 * b + e]; }
        for (let e = 0; e < 4; e++) s[o + 4 + e] = q.q[4 * b + e];
        s[o + 3] = q.state[b]; s[o + 11] = q.sleep[b]; s[o + 15] = q.held[b] ? 1 : 0;
      }
      put(B.body, s);
    }
    if (WL) bricks(WL);
    // constraints, in colour order
    const con = new ArrayBuffer(32 * nc), cu = new Uint32Array(con), cf = new Float32Array(con);
    const restS = new Float32Array(nc);
    for (let j = 0; j < nc; j++) {
      const c = C.order[j], o = 8 * j;
      cu[o] = d.ca[c]; cu[o + 1] = d.cb[c];
      cf[o + 2] = d.c0[c]; cf[o + 3] = d.comp[c]; cf[o + 4] = d.damp[c]; cf[o + 5] = d.cey[c]; cf[o + 6] = d.ck[c]; cf[o + 7] = d.chard[c];
      restS[j] = d.rest[c];
    }
    B.C = buf(32 * nc, SU | CD); B.rest = buf(4 * nc, SU | CD | CS); B.plastic = buf(4 * nc, SU | CD | CS); B.wp = buf(4 * nc, SU | CD | CS);
    put(B.C, con); put(B.rest, restS);
    const zerosC = new Float32Array(nc);
    // per-step uniforms (dynamic offsets) and per-colour ranges
    B.step = dev.createBuffer({ size: STEP_STRIDE * maxSteps, usage: GPUBufferUsage.UNIFORM | CD });
    B.range = dev.createBuffer({ size: STEP_STRIDE * C.ncol, usage: GPUBufferUsage.UNIFORM | CD });
    const rr = new Uint32Array(C.ncol * STEP_STRIDE / 4);
    C.ranges.forEach(([o, c], k) => { rr[k * STEP_STRIDE / 4] = o; rr[k * STEP_STRIDE / 4 + 1] = c; });
    put(B.range, rr);
    // pipelines: every kernel gets its storage buffers in the order its shader declares them
    dev.pushErrorScope('validation');   // an invalid kernel would leave every step undone, silently
    // the cars, if each fits in a workgroup's memory (see shaders): nodes and, colour by colour, constraints
    const cars = Array.from({ length: d.units || 1 }, () => ({ first: n, count: 0, col: C.ranges.map(() => [0, 0]) })), car = (a) => cars[d.unitOf ? d.unitOf[a] : 0];
    for (let a = n - 1; a >= 0; a--) { const q = car(a); q.first = a; q.count++; }
    C.ranges.forEach(([o, m], k) => { for (let j = o + m - 1; j >= o; j--) { const r = car(d.ca[C.order[j]]).col[k]; r[0] = j; r[1]++; } });   // (in a colour, one car's come after the other's)
    const most = Math.max(...cars.map(q => q.count)), fits = 12 * most <= dev.limits.maxComputeWorkgroupStorageSize ? most : 0;
    if (fits) { const rg = Uint32Array.from(cars.flatMap(q => [q.first, q.count, ...q.col.flat()])); B.RG = buf(4 * rg.length, SU | CD); put(B.RG, rg); }
    const sh = shaders(Object.assign({}, d, { honeycomb: H, fits, ncol: C.ncol }));
    const ubl = (size) => dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: size } }] });
    const stepL = ubl(STEP_SIZE), rangeL = ubl(16);
    const gStep = dev.createBindGroup({ layout: stepL, entries: [{ binding: 0, resource: { buffer: B.step, size: STEP_SIZE } }] });
    const gRange = dev.createBindGroup({ layout: rangeL, entries: [{ binding: 0, resource: { buffer: B.range, size: 16 } }] });
    const gBonds = WL && dev.createBindGroup({ layout: rangeL, entries: [{ binding: 0, resource: { buffer: B.bondRange, size: 16 } }] });
    function kernel(name, bufs) {   // bufs: [[buffer, writable], ...] in binding order
      const layout = dev.createBindGroupLayout({ entries: bufs.map(([, w], i) => ({ binding: i, visibility: GPUShaderStage.COMPUTE, buffer: { type: w ? 'storage' : 'read-only-storage' } })) });
      const layouts = (name === 'solve' && !fits) || name === 'bonds' ? [layout, stepL, rangeL] : [layout, stepL];
      const pipeline = dev.createComputePipeline({ layout: dev.createPipelineLayout({ bindGroupLayouts: layouts }), compute: { module: dev.createShaderModule({ code: sh[name] }), entryPoint: 'main' } });
      return { pipeline, group: dev.createBindGroup({ layout, entries: bufs.map(([b], i) => ({ binding: i, resource: { buffer: b } })) }) };
    }

    const K = {
      predict: kernel('predict', [[B.X, 1], [B.P, 1], [B.V, 1], [B.A]]),
      solve: kernel('solve', [[B.X, 1], [B.P], [B.NI], [B.C], [B.rest, 1], [B.plastic, 1], [B.wp, 1], ...(fits ? [[B.RG]] : [])]),
      ground: kernel('ground', [[B.X, 1], [B.P], [B.NI], [B.CT, 1], [B.IMPS, 1], [B.FIRST, 1], ...(B.HG ? [[B.HG]] : [])]),
      mark: kernel('mark', [[B.X], [B.XS, 1], ...(multi ? [[B.DC]] : [])]),
      heat: kernel('heat', [[B.X], [B.XS], [B.P], [B.NI], [B.Q, 1]]),
      heatC: kernel('heatC', [[B.X], [B.XS], [B.C], [B.rest], [B.Q, 1]]),
      friction: kernel('friction', [[B.X, 1], [B.P], [B.V, 1], [B.NI], [B.CT], ...(B.NRM ? [[B.NRM]] : []), ...(multi ? [[B.DC]] : [])]),
    };
    if (H) K.honeycomb = kernel('honeycomb', [[B.X, 1], [B.P], [B.NI], [B.CT, 1], [B.IMPS, 1], [B.FIRST, 1], [B.LN], [B.CD, 1], [B.CLAIM, 1], [B.WHC, 1]]);
    if (B.NRM) K.surface = kernel('surface', [[B.X, 1], [B.P], [B.NI], [B.CT, 1], [B.NRM, 1], [B.IMPS, 1], [B.FIRST, 1], ...(B.HG ? [[B.HG]] : [])]);
    if (multi) {
      K.cars = kernel('cars', [[B.X], [B.P], [B.NI], [B.DC, 1], [B.PR, 1], [B.IMPS, 1], [B.FIRST, 1]]);
      K.carFriction = kernel('carFriction', [[B.X], [B.P], [B.NI], [B.DC], [B.PR], [B.D2, 1]]);
      K.finish = kernel('finish', [[B.X, 1], [B.P], [B.V, 1], [B.D2]]);
    }
    if (WL) {
      K.brickPredict = kernel('brickPredict', [[B.body, 1], [B.KD]]);
      K.bonds = kernel('bonds', [[B.body, 1], [B.KD], [B.BD], [B.BR, 1]]);
      K.nodeBrick = kernel('nodeBrick', [[B.X, 1], [B.P], [B.NI], [B.body], [B.KD], [B.NX, 1], [B.NH, 1], [B.V], [B.IMPS, 1], [B.FIRST, 1]]);
      K.brickNodes = kernel('brickNodes', [[B.body, 1], [B.KD], [B.NX], [B.NH]]);
      K.brickContacts = kernel('brickContacts', [[B.body], [B.KD], [B.next, 1], [B.BH, 1]]);
      K.brickTake = kernel('brickTake', [[B.body, 1], [B.next]]);
      K.nodeBrickFriction = kernel('nodeBrickFriction', [[B.X, 1], [B.P], [B.NI], [B.body], [B.KD], [B.NX], [B.NH, 1]]);
      K.brickFriction = kernel('brickFriction', [[B.body], [B.KD], [B.next, 1], [B.BH], [B.NX], [B.NH], [B.WB, 1]]);
      K.bondHeat = kernel('bondHeat', [[B.body], [B.next], [B.BD], [B.BR], [B.WB, 1]]);
      K.brickSpeed = kernel('brickSpeed', [[B.body, 1], [B.next]]);
      K.nodeBrickBounce = kernel('nodeBrickBounce', [[B.V, 1], [B.NI], [B.body], [B.KD], [B.NX], [B.NH, 1]]);
      K.brickBounce = kernel('brickBounce', [[B.body], [B.KD], [B.next, 1], [B.BH], [B.NX], [B.NH]]);
    }
    const invalid = dev.popErrorScope();
    // one step, in the CPU's order
    const order = ['predict', ...(WL ? ['brickPredict'] : []), 'solve', ...(WL ? ['bonds'] : []), 'ground', ...(H ? ['honeycomb'] : []), ...(K.surface ? ['surface'] : []), ...(multi ? ['cars'] : []),
      ...(WL ? ['nodeBrick', 'brickNodes', 'brickContacts', 'brickTake'] : []), 'mark', ...(WL ? ['nodeBrickFriction'] : []), 'friction', ...(multi ? ['carFriction', 'finish'] : []), 'heat', 'heatC',
      ...(WL ? ['brickFriction', 'bondHeat', 'brickSpeed', 'nodeBrickBounce', 'brickBounce', 'brickTake'] : [])];
    const groups = (name) => name === 'honeycomb' ? H.lanes : name === 'heatC' ? nc : name === 'bondHeat' ? WL.bond.n : name.startsWith('brick') ? WL.nb : n;
    // read-back: X, V, rest, plastic, plastic work, impulses, first contact step, friction heat (and the honeycomb)
    const parts = [[B.X, 12 * n], [B.V, 12 * n], [B.rest, 4 * nc], [B.plastic, 4 * nc], [B.wp, 4 * nc], [B.IMPS, 32 * n], [B.FIRST, 4 * n], [B.Q, 4 * (n + nc)]];
    if (H) parts.push([B.CD, 8 * nCells], [B.WHC, 4 * nCells]);
    const wallAt = parts.length;
    if (WL) parts.push([B.body, 96 * WL.nb], [B.BR, 16 * WL.bond.n], [B.WB, 4 * (WL.nb + WL.bond.n)]);
    const offs = [];
    let total = 0;
    for (const [, sz] of parts) { offs.push(total); total += Math.ceil(sz / 16) * 16; }
    const staging = dev.createBuffer({ size: total, usage: GPUBufferUsage.MAP_READ | CD });
    let lost = false;

    // rolls: each vehicle's forward direction in the ground plane [x, z], for its wheels
    // t0: the time at the first step's start (moving boxes are where they are at each step's end)
    async function run(dts, rolls, base, t0 = 0) {
      if (lost) throw new Error('the GPU solver was stopped');
      const bad = await invalid;
      if (bad) throw new Error('a GPU program is not valid here: ' + bad.message);
      const k = Math.min(dts.length, maxSteps), su = new ArrayBuffer(STEP_STRIDE * k), sf = new Float32Array(su), si = new Uint32Array(su);
      let tt = t0;
      for (let s = 0; s < k; s++) {
        const o = s * STEP_STRIDE / 4;
        tt += dts[s];
        sf[o] = dts[s]; si[o + 1] = base + s; sf[o + 2] = tt; si[o + 3] = s ? 0 : 1;
        rolls.forEach((r, u) => { sf[o + 4 + 4 * u] = r[0]; sf[o + 5 + 4 * u] = r[1]; });
        sf[o + 6] = org[0]; sf[o + 7] = org[1];
      }
      dev.queue.writeBuffer(B.step, 0, su);
      const enc = dev.createCommandEncoder(), pass = enc.beginComputePass();
      for (let s = 0; s < k; s++) {
        const so = [s * STEP_STRIDE];
        for (const name of order) {
          const q = K[name];
          pass.setPipeline(q.pipeline); pass.setBindGroup(0, q.group); pass.setBindGroup(1, gStep, so);
          if (name === 'solve' && fits) pass.dispatchWorkgroups(cars.length);
          else if (name === 'solve' || name === 'bonds') {
            const G = name === 'solve' ? C : bonds, gr = name === 'solve' ? gRange : gBonds;
            for (let c = 0; c < G.ncol; c++) { pass.setBindGroup(2, gr, [c * STEP_STRIDE]); pass.dispatchWorkgroups(Math.ceil(G.ranges[c][1] / WG)); }
          } else pass.dispatchWorkgroups(Math.ceil(groups(name) / WG));
        }
      }
      pass.end();
      parts.forEach(([b, sz], i) => enc.copyBufferToBuffer(b, 0, staging, offs[i], Math.ceil(sz / 4) * 4));
      dev.queue.submit([enc.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const all = staging.getMappedRange(), F = (i, len) => new Float32Array(all.slice(offs[i], offs[i] + 4 * len));
      const restC = F(2, nc), plC = F(3, nc), wpC = F(4, nc);
      const rel = F(0, 3 * n), imps = F(5, 8 * n), abs = Float64Array.from(rel);
      for (let a = 0; a < n; a++) { abs[3 * a] += org[0]; abs[3 * a + 2] += org[1]; imps[8 * a + 1] += imps[8 * a] * org[0]; imps[8 * a + 3] += imps[8 * a] * org[1]; }
      if (centre(rel)) put(B.X, rel);
      const out = { X: abs, V: F(1, 3 * n), imps, first: new Uint32Array(all.slice(offs[6], offs[6] + 4 * n)),
        rest: new Float32Array(nc), plastic: new Float32Array(nc), wp: new Float32Array(nc), heat: 0, steps: k };
      for (const q of F(7, n + nc)) out.heat += q;
      for (let j = 0; j < nc; j++) { const c = C.order[j]; out.rest[c] = restC[j]; out.plastic[c] = plC[j]; out.wp[c] = wpC[j]; }
      if (H) {
        const cd = F(8, 2 * nCells);
        out.crush = new Float32Array(nCells);
        for (let i = 0; i < nCells; i++) out.crush[i] = cd[2 * i];
        out.whc = F(9, nCells);
      }
      if (WL) {
        // the bricks as in bricks(), how fast each hit the ground, and the joints broken so far ([1, force, stretch, -] each)
        const nb = WL.nb, bo = WL.bond, s = F(wallAt, 24 * nb), br = F(wallAt + 1, 4 * bo.n);
        const w = out.wall = { c: new Float64Array(3 * nb), q: new Float64Array(4 * nb), v: new Float64Array(3 * nb), w: new Float64Array(3 * nb), state: new Uint8Array(nb), sleep: new Float64Array(nb), hit: new Float64Array(nb), broke: new Float32Array(4 * bo.n) };
        for (let b = 0; b < nb; b++) {
          const o = 24 * b;
          for (let e = 0; e < 3; e++) { w.c[3 * b + e] = WL.center[3 * b + e] + s[o + e]; w.v[3 * b + e] = s[o + 8 + e]; w.w[3 * b + e] = s[o + 12 + e]; }
          for (let e = 0; e < 4; e++) w.q[4 * b + e] = s[o + 4 + e];
          w.state[b] = s[o + 3]; w.sleep[b] = s[o + 11]; w.hit[b] = s[o + 19];
        }
        for (let j = 0; j < bo.n; j++) w.broke.set(br.subarray(4 * j, 4 * j + 4), 4 * bonds.order[j]);
        for (const q of F(wallAt + 2, nb + bo.n)) out.heat += q;
        dev.queue.writeBuffer(B.WB, 0, zerosB);
      }
      staging.unmap();
      // the plastic work, impulses, first contact, friction heat and crush work are per batch
      dev.queue.writeBuffer(B.wp, 0, zerosC); dev.queue.writeBuffer(B.Q, 0, zerosQ); dev.queue.writeBuffer(B.IMPS, 0, zerosI); dev.queue.writeBuffer(B.FIRST, 0, noFirst);
      if (H) dev.queue.writeBuffer(B.WHC, 0, zerosW);
      return out;
    }
    // between batches: an acceleration for every node over the coming steps (null: none), and new
    // masses (with the springs' damping), ground heights and wheels after a part came off or a tyre burst
    let pushed = false;
    function push(a) { if (a || pushed) put(B.A, a || new Float32Array(3 * n)); pushed = !!a; }
    function update(q) {
      putNodes(q);
      let same = true;
      for (let j = 0; j < nc; j++) { const v = Math.fround(q.damp[C.order[j]]); if (cf[8 * j + 4] !== v) { cf[8 * j + 4] = v; same = false; } }
      if (!same) put(B.C, con);
    }
    function destroy() { lost = true; for (const b of Object.values(B)) b.destroy(); staging.destroy(); }
    return { run, push, update, bricks, destroy, colours: C.ncol, maxSteps, name: gpu.name };
  }

  return { init, lattice, colour, get available() { return typeof navigator !== 'undefined' && !!navigator.gpu; } };
})();
if (typeof window !== 'undefined') window.CrashGPU = CrashGPU;
