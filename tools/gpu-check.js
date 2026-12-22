/* GPU solver check (WebGPU, js/gpu-lattice.js): runs the same crashes with the CPU solver and the
 * GPU solver in headless Chrome and compares what they compute.
 *   node tools/gpu-check.js            (all)
 *   node tools/gpu-check.js honeycomb  (scenarios whose name contains "honeycomb"; "scaling" for the timing)
 * Needs Chrome with WebGPU (the page is opened from disk, a secure context). The scenarios are
 * rigid-barrier crashes in which nothing comes off, then hard ones in which parts and wheels do and
 * tyres burst (the same ones have to, within TIME of each other), then the crash labs' set-ups
 * (offset barrier, honeycomb, two cars, side trolley, pole), then the game modes' world (a box wall,
 * a moving box, two cars among a building and a post, slopes and a crest), then the brick wall with each mortar. Which
 * joints fail is chaotic (a tenth of a km/h changes it on the CPU too), so those compare the mean
 * of three crashes at almost the same speed.
 * Differences come from the order the GPU works in (constraints in colour groups, car-to-car
 * contacts gathered per node) and its 32-bit floats. Fails if a GPU run errors or falls back to the
 * CPU, or if what a test reports differs by more than its tolerance. Friction heat is a small
 * difference of large terms, so its tolerance is a share of the impact's energy, not of itself. */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const page = 'file:///' + path.join(__dirname, '..', 'index.html').split(path.sep).join('/');
const SC = [['lab', 56], ['lab', 40], ['lexus', 56], ['mustang', 48]];
const GAIN = 0.02;   // the most energy a run on the GPU may gain, as a share of what it starts with (rounding)
const TOL = { crush: 0.06, peak: 0.12, dv: 0.03, plastic: 0.08, friction: 0.005 };   // relative (friction: of the impact's energy)
const TIME = 0.01;   // s, for when a part comes loose or a tyre bursts
const LATE = 0.3;    // s after contact: panels still swinging then let go sooner or later by chance; listed, not compared
const diff = (k, c, g) => k === 'friction' || k === 'low' ? Math.abs(g[k] - c[k]) : Math.abs(g[k] / c[k] - 1);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const filter = process.argv[2] || '';
const want = (name) => !filter || name.includes(filter);

(async () => {
  const port = 9300 + Math.floor(Math.random() * 300);
  const proc = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'gpuc-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); } catch { /* not up yet */ } }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let id = 0; const pending = new Map(), log = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') log.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  });
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text); return r.result.result.value; };
  await send('Runtime.enable');
  await send('Page.navigate', { url: page });
  for (let i = 0; i < 100; i++) { await sleep(200); if (await ev('!!(window.CrashPhysics && window.CrashGPU && window.CrashGuidance)').catch(() => false)) break; }
  const gpuName = await ev(`CrashGPU.init().then(g => g.name, e => 'ERROR ' + e.message)`);
  console.log('GPU:', gpuName);
  if (gpuName.startsWith('ERROR')) { console.log(log.join('\n')); proc.kill(); process.exit(1); }
  let failures = 0;
  for (const [veh, kmh] of SC) {
    if (!want(`${veh} ${kmh} km/h`)) continue;
    const r = await ev(`(async () => {
      const Phys = CrashPhysics, V = CrashVehicles.get('${veh}'), ax = Phys.axles(V), speed = ${kmh} / 3.6;
      const app = CrashGuidance.createApproach({ speed, angle: 0, massKg: V.massKg, wheelbase: ax.wheelbase, rearToCenter: -ax.rearX, length: V.length, width: V.width });
      while (app.gap() > 0.01 + speed * 0.004) app.step(0.001);
      const cfg = { vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', barrier: 'rigid', pose: app.pose(), speed: app.state.v, yawRate: app.state.yawRate };
      const out = {};
      for (const kind of ['cpu', 'gpu']) {
        const gpu = kind === 'gpu' ? await CrashGPU.init() : null;
        const t0 = performance.now(), sim = Phys.createImpactSim(Object.assign({ gpu }, cfg));
        while (!sim.done) { sim.advance(50); if (gpu) await new Promise(r => setTimeout(r, 0)); }
        const ms = performance.now() - t0, res = sim.finalize();
        if (!res) { out[kind] = { error: String(sim.error && sim.error.message || 'no result') }; continue; }
        const m = res.metrics, E = res.frames.energy, e = E[E.length - 1];
        out[kind] = { ms, crush: m.maxCrush, peak: m.peakDecelG, dv: m.deltaV, stop: m.timeToStop, rebound: m.rebound, plastic: e.plastic / m.energyInitial, friction: e.friction / m.energyInitial,
          parts: res.debris.length, solver: res.solver, frames: res.frames.t.length };
      }
      return out;
    })()`);
    const c = r.cpu, g = r.gpu;
    if (g.solver && g.solver.kind !== 'gpu') g.error = 'the CPU solved it: ' + g.solver.fallback;
    if (c.error || g.error) { failures++; console.log(`${veh} ${kmh} km/h: ERROR cpu ${c.error || 'ok'}, gpu ${g.error || 'ok'}`); continue; }
    const rel = (k) => diff(k, c, g);
    const bad = Object.keys(TOL).filter(k => !(rel(k) <= TOL[k]));
    if (bad.length || c.parts || g.parts) failures++;
    console.log(`\n=== ${veh} ${kmh} km/h  (GPU: ${g.solver.colours} colour groups, ${g.solver.steps} steps in ${g.solver.batches} batches)`);
    const row = (name, k, f, u) => console.log(`  ${name.padEnd(22)} CPU ${f(c[k]).padStart(8)}  GPU ${f(g[k]).padStart(8)} ${u.padEnd(3)} ${(100 * rel(k)).toFixed(1).padStart(5)}%${TOL[k] ? (rel(k) <= TOL[k] ? '  ok' : '  OVER ' + (100 * TOL[k]) + '%') : ''}`);
    row('max crush', 'crush', v => (v * 1000).toFixed(0), 'mm');
    row('peak deceleration', 'peak', v => v.toFixed(1), 'g');
    row('speed change', 'dv', v => (v * 3.6).toFixed(1), 'km/h');
    row('time to stop', 'stop', v => (v * 1000).toFixed(0), 'ms');
    row('plastic energy', 'plastic', v => (v * 100).toFixed(1), '%');
    row('friction heat', 'friction', v => (v * 100).toFixed(2), '%');
    console.log(`  wall time              CPU ${c.ms.toFixed(0).padStart(6)} ms  GPU ${g.ms.toFixed(0).padStart(6)} ms (of which waiting on the GPU ${g.solver.ms.toFixed(0)} ms)`);
  }
  // Hard barrier crashes: which parts come loose, leave the car and which tyres burst, and when
  for (const [veh, kmh, damage] of [['lexus', 150, 'realistic'], ['mustang', 150, 'realistic'], ['lexus', 150, 'dramatic']]) {
    const name = `parts: ${veh} 150 km/h, ${damage} damage`;
    if (!want(name)) continue;
    const r = await ev(`(async () => {
      const Phys = CrashPhysics, V = CrashVehicles.get('${veh}'), out = {};
      for (const kind of ['cpu', 'gpu']) {
        const gpu = kind === 'gpu' ? await CrashGPU.init() : null;
        const t0 = performance.now(), sim = Phys.createImpactSim({ gpu, vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: '${damage}', barrier: 'rigid', pose: { x: -V.xMin - V.length - 0.05, z: 0, heading: 0 }, speed: ${kmh} / 3.6 });
        while (!sim.done) { sim.advance(50); if (gpu) await new Promise(r => setTimeout(r, 0)); }
        const ms = performance.now() - t0, res = sim.finalize();
        if (!res) { out[kind] = { error: String(sim.error && sim.error.message || 'no result') }; continue; }
        const m = res.metrics, E = res.frames.energy, e = E[E.length - 1], ev = {};
        for (const d of res.debris) { const n = d.key ? 'Wheel ' + d.key : d.name.replace(/^[A-Z]+_(Ext_)?/, ''); ev[n + ' loose'] = d.t - res.T0; if (d.kind === 'part') ev[n + ' off'] = d.free === null ? null : d.free - res.T0; }
        for (const b of res.bursts) if (b.t >= 0) ev['Tyre ' + b.key + ' burst'] = b.t - res.T0;
        out[kind] = { ms, ev, crush: m.maxCrush, peak: m.peakDecelG, dv: m.deltaV, plastic: e.plastic / m.energyInitial, residual: Math.max(...E.map(q => Math.abs(q.contactSolver))) / m.energyInitial,
          rest: res.debris.map(d => { const f = res.frames.bricks[res.frames.bricks.length - 1]; return [f[7 * d.body], f[7 * d.body + 1], f[7 * d.body + 2]].map(v => +v.toFixed(1)); }), solver: res.solver };
      }
      return out;
    })()`);
    const c = r.cpu, g = r.gpu;
    if (g.solver && g.solver.kind !== 'gpu') g.error = 'the CPU solved it: ' + g.solver.fallback;
    if (c.error || g.error) { failures++; console.log(`\n=== ${name}: ERROR cpu ${c.error || 'ok'}, gpu ${g.error || 'ok'}`); continue; }
    console.log(`\n=== ${name}`);
    for (const k of new Set([...Object.keys(c.ev), ...Object.keys(g.ev)])) {
      const a = c.ev[k], b = g.ev[k], late = (v) => v === undefined || v === null || v > LATE;
      const ok = (late(a) && late(b)) || (!late(a) && !late(b) && Math.abs(a - b) <= TIME);
      if (!ok) failures++;
      const f = (v) => (v === undefined ? 'no' : v === null ? 'never' : (v * 1000).toFixed(1)).padStart(7);
      console.log(`  ${k.padEnd(26)} CPU ${f(a)}  GPU ${f(b)} ms  ${!ok ? 'DIFFERS' : late(a) ? '(late)' : 'ok'}`);
    }
    for (const k of ['crush', 'peak', 'dv', 'plastic']) {
      const rel = diff(k, c, g), ok = rel <= TOL[k];
      if (!ok) failures++;
      console.log(`  ${k.padEnd(26)} CPU ${c[k].toFixed(3)}  GPU ${g[k].toFixed(3)}  ${(100 * rel).toFixed(1)}%  ${ok ? 'ok' : 'OVER ' + (100 * TOL[k]) + '%'}`);
    }
    console.log(`  energy not accounted for   CPU ${(100 * c.residual).toFixed(1)}%  GPU ${(100 * g.residual).toFixed(1)}%;  wall time CPU ${c.ms.toFixed(0)} ms  GPU ${g.ms.toFixed(0)} ms`);
    if (process.argv.includes('--where')) console.log('  parts end up at (x, y, z)\n   CPU', JSON.stringify(c.rest), '\n   GPU', JSON.stringify(g.rest));
  }
  // The crash labs' set-ups: the offset barrier with and without its honeycomb face, two cars, the
  // side-impact trolley and the pole. Each is built in the page as the labs build it (simplified
  // approaches), run with both solvers, and compared on what the lab reports.
  // a height grid of 80 x 80 m round (x, z), as RaceCrash.groundAround makes: h(x, z) gives the height
  const GROUND = `((x, z, f) => { const h = new Float32Array(161 * 161); for (let j = 0; j < 161; j++) for (let i = 0; i < 161; i++) h[161 * j + i] = f(x - 40 + i / 2, z - 40 + j / 2); return { x0: x - 40, z0: z - 40, step: 0.5, nx: 161, nz: 161, h }; })`;
  const LABS = [
    ['overlap 40% honeycomb, 40 mph', `(() => { const V = CrashVehicles.get('lexus'), W = V.width, sp = 64 / 3.6, ax = Phys.axles(V), face = Phys.HONEYCOMB.main.depth + Phys.HONEYCOMB.bumper.depth;
      const app = CrashGuidance.createApproach({ speed: sp, angle: 0, massKg: V.massKg, wheelbase: ax.wheelbase, rearToCenter: -ax.rearX, length: V.length, width: V.width });
      while (app.gap() > 0.01 + sp * 0.004 + face) app.step(0.001);
      return { vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', barrier: 'offset', measure: true, structure: { footwell: true },
        offset: { zEdge: -W / 2 + 0.4 * W, side: -1, width: 1, height: 1.5, edgeRadius: 0, honeycomb: true }, pose: app.pose(), speed: app.state.v, yawRate: app.state.yawRate }; })()`,
      [['peak deceleration', 'peak', 0.15, 'g', 1], ['max crush', 'crush0', 0.08, 'mm', 1000], ['honeycomb crushed', 'hc', 0.10, 'mm', 1000], ['hinge pillar intrusion', 'hinge', 0.25, 'mm', 1000], ['plastic energy', 'plastic', 0.10, '%', 100]]],
    ['overlap 25% rigid, 40 mph', `(() => { const V = CrashVehicles.get('lexus'), W = V.width, sp = 64 / 3.6, ax = Phys.axles(V);
      const app = CrashGuidance.createApproach({ speed: sp, angle: 0, massKg: V.massKg, wheelbase: ax.wheelbase, rearToCenter: -ax.rearX, length: V.length, width: V.width });
      while (app.gap() > 0.01 + sp * 0.004) app.step(0.001);
      return { vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', barrier: 'offset', measure: true, structure: { footwell: true },
        offset: { zEdge: -W / 2 + 0.25 * W, side: -1, width: 1, height: 1.5, edgeRadius: 0.15, honeycomb: false }, pose: app.pose(), speed: app.state.v, yawRate: app.state.yawRate }; })()`,
      [['peak deceleration', 'peak', 0.15, 'g', 1], ['max crush', 'crush0', 0.08, 'mm', 1000], ['hinge pillar intrusion', 'hinge', 0.25, 'mm', 1000], ['plastic energy', 'plastic', 0.10, '%', 100]]],
    ['two cars, Mustang vs Lexus 2,400 kg, 40 mph each', `(() => { const A = CrashVehicles.get('mustang'), B = CrashVehicles.get('lexus'), v = 40 * 0.44704, gap = 0.02 + 2 * v * 0.004;
      const fa = A.xMin + A.length, fb = B.xMin + B.length;
      return { barrier: 'none', measure: true, duration: 1.4, vehicles: [
        { vehicle: A, massKg: 1890, stiffness: 'standard', damage: 'realistic', pose: { x: -gap / 2 - fa, z: 0, heading: 0 }, speed: v },
        { vehicle: B, massKg: 2400, stiffness: 'standard', damage: 'realistic', pose: { x: gap / 2 + fb, z: 0, heading: Math.PI }, speed: v }] }; })()`,
      [['speed change, car A', 'dv0', 0.05, 'km/h', 3.6], ['speed change, car B', 'dv1', 0.05, 'km/h', 3.6], ['peak deceleration, car A', 'peak', 0.20, 'g', 1], ['crush, car A', 'crush0', 0.10, 'mm', 1000], ['crush, car B', 'crush1', 0.10, 'mm', 1000], ['friction heat', 'friction', 0.01, '%', 100]]],
    ['side impact, barrier trolley 37 mph, mild steel', `(() => { const V = CrashVehicles.get('lexus'), H = V.hPoint, W = V.width, M = CrashVehicles.MDB;
      return { barrier: 'none', measure: true, duration: 0.5, vehicles: [
        { vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: 0, z: 0, heading: 0 }, speed: 0, structure: { steel: 'mild' } },
        { vehicle: M, massKg: M.massKg, stiffness: 'standard', pose: { x: H[0] - 0.1, z: -W / 2 - 0.02 - (M.xMin + M.length), heading: Math.PI / 2 }, speed: 37 * 0.44704 }] }; })()`,
      [['B-pillar intrusion', 'bpillar', 0.15, 'mm', 1000], ['struck car speed change', 'dv0', 0.08, 'km/h', 3.6], ['plastic energy', 'plastic', 0.12, '%', 100]]],
    ['side impact, pole 20 mph', `(() => { const V = CrashVehicles.get('lexus'), H = V.hPoint, W = V.width;
      return { barrier: 'pole', measure: true, duration: 0.5, sled: true, pole: { x: H[0] + 0.05, z: -W / 2 - Phys.POLE_RADIUS - 0.03 },
        vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: 0, z: 0, heading: 0 }, speed: 0, velocity: [0, -20 * 0.44704], structure: { steel: 'uhss' } }] }; })()`,
      [['B-pillar intrusion', 'bpillar', 0.15, 'mm', 1000], ['car speed change', 'dv0', 0.08, 'km/h', 3.6], ['plastic energy', 'plastic', 0.12, '%', 100], ['friction heat', 'friction', 0.01, '%', 100]]],
    // the game modes' world (boxes and posts; a box that moves): Race and Destruction crashes
    ['world: box wall turned 30 degrees, Lexus 56 km/h', `(() => { const V = CrashVehicles.get('lexus'), th = 30 * Math.PI / 180, c = Math.cos(th), s = Math.sin(th), x0 = -(V.xMin + V.length) - 0.25;
      return { barrier: 'world', world: { boxes: [{ x: 1.5 * c, z: 1.5 * s, hx: 1.5, hz: 9, angle: th, height: 3 }] }, measure: true, duration: 0.6,
        vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: x0 * c, z: x0 * s, heading: th }, velocity: [56 / 3.6 * c, 56 / 3.6 * s] }] }; })()`,
      [['peak deceleration', 'peak', 0.15, 'g', 1], ['max crush', 'crush0', 0.08, 'mm', 1000], ['speed change', 'dv0', 0.05, 'km/h', 3.6], ['plastic energy', 'plastic', 0.10, '%', 100], ['friction heat', 'friction', 0.01, '%', 100]]],
    // where the Race game's streets are: 32-bit positions are coarser the further out they are
    ['world: a box wall 360 m from the origin, Lexus 56 km/h', `(() => { const V = CrashVehicles.get('lexus');
      return { barrier: 'world', world: { boxes: [{ x: 303, z: -200, hx: 1.5, hz: 9, angle: 0, height: 3, top: true }] }, measure: true, duration: 0.6,
        vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: 301.3 - V.xMin - V.length, z: -200, heading: 0 }, velocity: [56 / 3.6, 0] }] }; })()`,
      [['peak deceleration', 'peak', 0.15, 'g', 1], ['max crush', 'crush0', 0.08, 'mm', 1000], ['speed change', 'dv0', 0.05, 'km/h', 3.6], ['plastic energy', 'plastic', 0.10, '%', 100]]],
    ['world: a takedown at 144 km/h, tumbling over a 0.8 m barrier', `(() => { const V = CrashVehicles.get('lexus');
      return { barrier: 'world', world: { boxes: [{ x: 303.2, z: -200, hx: 0.1, hz: 20, angle: -0.35, height: 0.8, top: true }] }, duration: 0.8, minDuration: 0.6,
        vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'dramatic', pose: { x: 300 - V.xMin - V.length, z: -200, heading: 0 }, velocity: [40, 0], lift: 0.35, vy: 6, roll: 0.5, pitch: -0.08, yawRate: 2.5 }] }; })()`,
      [['height energy at the end', 'potential', 0.10, 'kJ', 0.001]]],
    // uneven ground, as on the Race game's hills: a slope, the top of a crest, and two cars meeting on a slope
    ['world: up an 8% slope into a wall, 360 m from the origin, Lexus 80 km/h', `(() => { const V = CrashVehicles.get('lexus'), v = 80 / 3.6;
      return { barrier: 'world', world: { boxes: [{ x: 303, z: -200, hx: 1.5, hz: 9, angle: 0, height: 5 }], ground: ${GROUND}(300, -200, (x) => 0.08 * (x - 299)) }, measure: true, duration: 0.8,
        vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: 301.1 - V.xMin - V.length, z: -200, heading: 0 }, velocity: [v, 0], lift: -0.02, vy: 0.08 * v, pitch: Math.atan(0.08), roll: 0 }] }; })()`,
      [['peak deceleration', 'peak', 0.15, 'g', 1], ['max crush', 'crush0', 0.08, 'mm', 1000], ['speed change', 'dv0', 0.05, 'km/h', 3.6], ['plastic energy', 'plastic', 0.10, '%', 100], ['friction heat', 'friction', 0.01, '%', 100], ['lowest point above the hill', 'low', 0.01, 'mm', 1000]]],
    ['world: sliding sideways over a crest and against a turned wall, Mustang 60 km/h', `(() => { const V = CrashVehicles.get('mustang'), v = 60 / 3.6;
      return { barrier: 'world', world: { boxes: [{ x: -146, z: 87, hx: 6, hz: 0.5, angle: 0.3, height: 3 }], ground: ${GROUND}(-150, 80, (x, z) => 0.8 - (z - 78) * (z - 78) / 80 + 0.03 * (x + 150)) }, measure: true, duration: 0.8,
        vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: -150, z: 81, heading: 0.2 }, velocity: [3, v], lift: 0.6, vy: 0, pitch: 0.02, roll: 0.05 }] }; })()`,
      [['speed change', 'dv0', 0.08, 'km/h', 3.6], ['plastic energy', 'plastic', 0.12, '%', 100], ['friction heat', 'friction', 0.02, '%', 100], ['lowest point above the hill', 'low', 0.01, 'mm', 1000]]],
    ['world: Lexus and Mustang head-on on a 6% slope, 2 x 60 km/h', `(() => { const V = CrashVehicles.get('lexus'), M = CrashVehicles.get('mustang'), v = 60 / 3.6, gap = 0.02 + 2 * v * 0.004, p = Math.atan(0.06);
      const car = (V, x, h, s) => ({ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x, z: 50, heading: h }, velocity: [s * v, 0], lift: 0.06 * (x - 100), vy: s * 0.06 * v, pitch: s * p, roll: 0 });
      return { barrier: 'world', measure: true, duration: 0.8, world: { boxes: [], ground: ${GROUND}(100, 50, (x) => 0.06 * (x - 100)) }, vehicles: [car(V, 100 - gap / 2 - V.xMin - V.length, 0, 1), car(M, 100 + gap / 2 + M.xMin + M.length, Math.PI, -1)] }; })()`,
      [['speed change, Lexus', 'dv0', 0.06, 'km/h', 3.6], ['speed change, Mustang', 'dv1', 0.06, 'km/h', 3.6], ['crush, Lexus', 'crush0', 0.12, 'mm', 1000], ['crush, Mustang', 'crush1', 0.12, 'mm', 1000], ['lowest point above the hill', 'low', 0.01, 'mm', 1000]]],
    ['world: a tanker-sized box at 15 m/s into a stopped Lexus', `(() => { const V = CrashVehicles.get('lexus');
      return { barrier: 'world', measure: true, duration: 0.6, minDuration: 0.6, world: { boxes: [{ x: 0, z: -4.5, hx: 6, hz: 1.25, angle: 0, height: 3.2, vx: 0, vz: 15, top: true }] },
        vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: -V.xMin - V.length / 2, z: 0, heading: 0 }, velocity: [0, 0], structure: { steel: 'mild' } }] }; })()`,
      [['car speed change', 'dv0', 0.10, 'km/h', 3.6], ['B-pillar intrusion', 'bpillar', 0.25, 'mm', 1000]]],   // (it starts still: no energy to share out)
    ['world: Lexus and Mustang head-on, 2 x 80 km/h, by a building and a lamp post', `(() => { const V = CrashVehicles.get('lexus'), M = CrashVehicles.get('mustang'), v = 80 / 3.6, fa = V.xMin + V.length, fb = M.xMin + M.length, gap = 0.02 + 2 * v * 0.004;
      return { barrier: 'world', measure: true, duration: 1.0, world: { boxes: [{ x: 1, z: 4.5, hx: 6, hz: 2, angle: 0.1, height: 12 }], cyls: [{ x: -2, z: -2.6, r: 0.16, height: 6 }] },
        vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: -gap / 2 - fa, z: 0, heading: 0 }, velocity: [v, 0] },
          { vehicle: M, massKg: M.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: gap / 2 + fb, z: 0.3, heading: Math.PI }, velocity: [-v, 0] }] }; })()`,
      [['speed change, Lexus', 'dv0', 0.06, 'km/h', 3.6], ['speed change, Mustang', 'dv1', 0.06, 'km/h', 3.6], ['crush, Lexus', 'crush0', 0.12, 'mm', 1000], ['crush, Mustang', 'crush1', 0.12, 'mm', 1000]]],
  ];
  for (const [name, build, rows] of LABS) {
    if (!want(name)) continue;
    const r = await ev(`(async () => {
      const Phys = CrashPhysics, cfg = ${build}, out = {};
      const meas = (res, u, nm, axis, sign) => { const M = res.units[u].measure; if (!M) return NaN; const q = M.names.indexOf(nm); let m = -Infinity; for (const fr of M.frames) m = Math.max(m, sign * fr[3 * q + axis]); return m; };
      for (const kind of ['cpu', 'gpu']) {
        const gpu = kind === 'gpu' ? await CrashGPU.init() : null;
        const t0 = performance.now(), sim = Phys.createImpactSim(Object.assign({ gpu }, cfg));
        while (!sim.done) { sim.advance(50); if (gpu) await new Promise(r => setTimeout(r, 0)); }
        const ms = performance.now() - t0, res = sim.finalize();
        if (!res) { out[kind] = { error: String(sim.error && sim.error.message || 'no result') }; continue; }
        const E = res.frames.energy, e = E[E.length - 1], U = res.units;
        const H = res.offset && res.offset.honeycomb, last = H ? H.frames[H.frames.length - 1] : null;
        // the lowest a structural node ever is above uneven ground (m)
        const hill = cfg.world && cfg.world.ground;
        let low = Infinity;
        if (hill) for (const X of res.frames.pos) for (const u of U) for (let a = 0; a < u.car.n; a++) { const o = 3 * (u.off + a); if (!u.car.ghost[a]) low = Math.min(low, X[o + 1] - Phys.groundHeight(hill, X[o], X[o + 2])); }
        out[kind] = { ms, low, solver: res.solver, potential: e.potential, gain: -Math.min(...E.map(q => q.contactSolver)) / Math.max(res.metrics.energyInitial, e.pushed || 0), parts: res.debris.filter(d => d.t < res.T0 + ${LATE}).map(d => 'car ' + 'AB'[d.unit] + ' ' + (d.key ? 'wheel ' + d.key : d.name.replace(/^[A-Z]+_(Ext_)?/, ''))).sort().join(', '), peak: U[0].metrics.peakDecelG, plastic: e.plastic / res.metrics.energyInitial, friction: e.friction / res.metrics.energyInitial,
          crush0: U[0].metrics.maxCrush, crush1: U[1] ? U[1].metrics.maxCrush : NaN, dv0: U[0].metrics.deltaVVector, dv1: U[1] ? U[1].metrics.deltaVVector : NaN,
          hc: last ? Math.max(...last) : NaN, hinge: meas(res, 0, 'hinge', 0, -1), bpillar: meas(res, 0, 'bpillarMid', 2, 1) };
      }
      return out;
    })()`);
    const c = r.cpu, g = r.gpu;
    if (c.error || g.error) { failures++; console.log(`\n=== ${name}: ERROR cpu ${c.error || 'ok'}, gpu ${g.error || 'ok'}`); continue; }
    if (g.solver.kind !== 'gpu') { failures++; console.log(`\n=== ${name}: the GPU did not run it (${g.solver.fallback})`); continue; }
    console.log(`\n=== ${name}  (GPU: ${g.solver.colours} colour groups, ${g.solver.steps} steps in ${g.solver.batches} batches)`);
    for (const [label, k, tol, unit, scale] of rows) {
      const rel = diff(k, c, g), ok = rel <= tol, show = (v) => k === 'low' ? (1000 * v).toFixed(1).padStart(5) + ' mm' : (100 * v).toFixed(1).padStart(5) + '%';
      if (!ok) failures++;
      console.log(`  ${label.padEnd(27)} CPU ${(c[k] * scale).toFixed(1).padStart(8)}  GPU ${(g[k] * scale).toFixed(1).padStart(8)} ${unit.padEnd(4)} ${show(rel)}  ${ok ? 'ok' : 'OVER ' + show(tol).trim()}`);
    }
    if (!(g.gain <= GAIN)) failures++;
    console.log(`  energy from nowhere         CPU ${(100 * c.gain).toFixed(1).padStart(8)}  GPU ${(100 * g.gain).toFixed(1).padStart(8)} %           ${g.gain <= GAIN ? 'ok' : 'OVER ' + (100 * GAIN) + '%'}`);
    if (c.parts !== g.parts) failures++;
    if (c.parts || g.parts) console.log(`  came loose                  ${c.parts === g.parts ? c.parts + '  ok' : `CPU ${c.parts || 'nothing'}; GPU ${g.parts || 'nothing'}  DIFFERS`}`);
    console.log(`  wall time                   CPU ${c.ms.toFixed(0).padStart(6)} ms  GPU ${g.ms.toFixed(0).padStart(6)} ms`);
  }
  // The brick wall. The rebound off the strong wall depends on the order the joints are solved in: the
  // CPU solver gives the GPU's figure when it takes them in the GPU's order.
  for (const [veh, strength, dv] of [['lab', 'weak', 0.05], ['lab', 'standard', 0.05], ['lab', 'strong', 0.15], ['lexus', 'standard', 0.08]]) {
    const name = `brick: ${veh} 56 km/h, ${strength} mortar`;
    if (!want(name)) continue;
    const r = await ev(`(async () => {
      const V = CrashVehicles.get('${veh}'), out = {};
      for (const kind of ['cpu', 'gpu']) {
        const gpu = kind === 'gpu' ? await CrashGPU.init() : null, o = out[kind] = { crush: 0, peak: 0, dv: 0, plastic: 0, bricks: 0, broken: 0, moved: 0, ms: 0 };
        for (const kmh of [55.9, 56, 56.1]) {
          const t0 = performance.now(), sim = CrashPhysics.createImpactSim({ gpu, vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', barrier: 'brick', wallStrength: '${strength}', pose: { x: -V.xMin - V.length - 0.05, z: 0, heading: 0 }, speed: kmh / 3.6 });
          while (!sim.done) { sim.advance(50); if (gpu) await new Promise(r => setTimeout(r, 0)); }
          const res = sim.finalize();
          if (!res) { o.error = String(sim.error && sim.error.message || 'no result'); break; }
          if (gpu && res.solver.kind !== 'gpu') { o.error = 'the CPU solved it: ' + res.solver.fallback; break; }
          const m = res.metrics, F = res.frames, E = F.energy, add = (k, v) => { o[k] += v / 3; }, first = F.bricks[0], last = F.bricks[F.bricks.length - 1];
          add('ms', performance.now() - t0); add('crush', m.maxCrush); add('peak', m.peakDecelG); add('dv', m.deltaV); add('plastic', E[E.length - 1].plastic / m.energyInitial);
          add('bricks', E[F.t.findIndex(t => t >= res.T0 + 0.05)].debrisKinetic / m.energyInitial);
          add('broken', res.events.filter(e => e.type === 'break').reduce((a, e) => a + e.count, 0));
          for (let b = 0; b < res.nbWall; b++) if (Math.hypot(...[0, 1, 2].map(d => last[7 * b + d] - first[7 * b + d])) > 0.05) add('moved', 1);
        }
      }
      return out;
    })()`);
    const c = r.cpu, g = r.gpu;
    if (c.error || g.error) { failures++; console.log(`\n=== ${name}: ERROR cpu ${c.error || 'ok'}, gpu ${g.error || 'ok'}`); continue; }
    console.log(`\n=== ${name}`);
    for (const [label, k, tol, unit, scale] of [['peak deceleration', 'peak', 0.12, 'g', 1], ['max crush', 'crush', 0.15, 'mm', 1000], ['speed change', 'dv', dv, 'km/h', 3.6], ['plastic energy', 'plastic', 0.12, '%', 100], ...(strength === 'strong' ? [] : [['energy in bricks at 50 ms', 'bricks', 0.15, '%', 100]])]) {
      const rel = diff(k, c, g), ok = rel <= tol;
      if (!ok) failures++;
      console.log(`  ${label.padEnd(26)} CPU ${(c[k] * scale).toFixed(1).padStart(8)}  GPU ${(g[k] * scale).toFixed(1).padStart(8)} ${unit.padEnd(4)} ${(100 * rel).toFixed(1).padStart(5)}%  ${ok ? 'ok' : 'OVER ' + (100 * tol) + '%'}`);
    }
    console.log(`  not compared               joints broken CPU ${c.broken.toFixed(0)}, GPU ${g.broken.toFixed(0)}; bricks out of place CPU ${c.moved.toFixed(0)}, GPU ${g.moved.toFixed(0)}; wall time CPU ${c.ms.toFixed(0)} ms, GPU ${g.ms.toFixed(0)} ms`);
  }
  // Scaling: the lab car's lattice at 1, 2 and 3 times the resolution (springs scaled with the
  // spacing, so the material stays as stiff), 56 km/h, the first 150 ms after contact
  console.log('\n=== scaling: lab car lattice refined, 56 km/h, 150 ms after contact');
  for (const f of want('scaling') ? [1, 2, 3] : []) {
    const r = await ev(`(async () => {
      const Phys = CrashPhysics, L = CrashVehicles.get('lab'), f = ${f};
      const V = Object.assign({}, L, { nx: (L.nx - 1) * f + 1, ny: (L.ny - 1) * f + 1, nz: (L.nz - 1) * f + 1, wheelI: L.wheelI.map(i => i * f), kScale: 1 / f,
        cabin: Object.assign({}, L.cabin, { topJ: L.cabin.topJ * f }) });
      const cfg = { vehicle: V, massKg: V.massKg, stiffness: 'standard', barrier: 'rigid', pose: { x: -L.length / 2 - 0.03, z: 0, heading: 0 }, speed: 56 / 3.6, duration: 0.15 };
      const out = {};
      for (const kind of ['cpu', 'gpu']) {
        const gpu = kind === 'gpu' ? await CrashGPU.init() : null;
        const t0 = performance.now(), sim = Phys.createImpactSim(Object.assign({ gpu }, cfg));
        while (!sim.done) { sim.advance(50); if (gpu) await new Promise(r => setTimeout(r, 0)); }
        const ms = performance.now() - t0, res = sim.finalize();
        out[kind] = res ? { ms, crush: res.metrics.maxCrush, n: sim.n, nc: res.units[0].car.cons.n, solver: res.solver } : { error: String(sim.error && sim.error.message) };
      }
      return out;
    })()`);
    const c = r.cpu, g = r.gpu;
    if (c.error || g.error) { failures++; console.log(`  x${f}: ERROR ${c.error || g.error}`); continue; }
    console.log(`  x${f}: ${String(c.n).padStart(6)} nodes ${String(c.nc).padStart(7)} springs  CPU ${c.ms.toFixed(0).padStart(6)} ms  GPU ${g.ms.toFixed(0).padStart(6)} ms (CPU / GPU ${(c.ms / g.ms).toFixed(2)})  ${g.solver.colours} colour groups  crush ${(c.crush * 1000).toFixed(0)} / ${(g.crush * 1000).toFixed(0)} mm`);
  }
  console.log(log.length ? '\n' + log.join('\n') : '');
  console.log(failures ? `${failures} scenario(s) failed` : 'GPU and CPU agree within the tolerances in every scenario');
  ws.close(); proc.kill(); process.exit(failures ? 1 : 0);
})();
