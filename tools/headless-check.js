/* Headless physics check: runs approach -> impact -> occupant for a set of scenarios in Node and
 * prints the key numbers. Exits non-zero if a run produces NaN, gains energy, misses contact, or
 * fails one of the destruction checks.
 *   node tools/headless-check.js            (all scenarios, shared out over half the processor's threads)
 *   node tools/headless-check.js rigid56    (scenarios whose name contains "rigid56")
 *   --jobs 1   (either of them in one process, the output in a fixed order)
 *
 * Lab-car scenarios: the original 13 crashes and the standing-wall test.
 * Imported cars (lexus, mustang): crashes in both damage modes, checked for what comes off, plus
 * a car standing still, a coasting car, a spinning free wheel, a dropped wheel, a half time step
 * and destruction on/off. Loose parts and bricks stay out of the car's body, and the
 * hood swings on its hinges before it breaks away.
 */
'use strict';
const path = require('path');
const Occ = require(path.join(__dirname, '../js/occupant.js'));
const Veh = require(path.join(__dirname, '../js/vehicles.js'));
const Phys = require(path.join(__dirname, '../js/physics.js'));
const Guid = require(path.join(__dirname, '../js/guidance.js'));

const MASS = { light: 1100, standard: 1500, heavy: 2200 };
const scenarios = [
  { name: 'rigid56-std', kmh: 56, angle: 0, mass: 'standard', stiff: 'standard', barrier: 'rigid' },
  { name: 'rigid30-std', kmh: 30, angle: 0, mass: 'standard', stiff: 'standard', barrier: 'rigid' },
  { name: 'rigid100-std', kmh: 100, angle: 0, mass: 'standard', stiff: 'standard', barrier: 'rigid' },
  { name: 'rigid150-std', kmh: 150, angle: 0, mass: 'standard', stiff: 'standard', barrier: 'rigid' },
  { name: 'rigid56-soft', kmh: 56, angle: 0, mass: 'standard', stiff: 'soft', barrier: 'rigid' },
  { name: 'rigid56-stiff', kmh: 56, angle: 0, mass: 'standard', stiff: 'stiff', barrier: 'rigid' },
  { name: 'rigid56-light', kmh: 56, angle: 0, mass: 'light', stiff: 'standard', barrier: 'rigid' },
  { name: 'rigid56-heavy', kmh: 56, angle: 0, mass: 'heavy', stiff: 'standard', barrier: 'rigid' },
  { name: 'rigid56-30deg', kmh: 56, angle: 30, mass: 'standard', stiff: 'standard', barrier: 'rigid' },
  { name: 'brick56-weak', kmh: 56, angle: 0, mass: 'standard', stiff: 'standard', barrier: 'brick', wall: 'weak' },
  { name: 'brick56-std', kmh: 56, angle: 0, mass: 'standard', stiff: 'standard', barrier: 'brick', wall: 'standard' },
  { name: 'brick56-strong', kmh: 56, angle: 0, mass: 'standard', stiff: 'standard', barrier: 'brick', wall: 'strong' },
  { name: 'brick30-std', kmh: 30, angle: 0, mass: 'standard', stiff: 'standard', barrier: 'brick', wall: 'standard' },
];
// imported cars: expect = what must (not) come off
const carScenarios = [
  { tag: 'rigid30', kmh: 30, damage: 'realistic', expect: 'intact' },
  { tag: 'rigid56', kmh: 56, damage: 'realistic', expect: 'keeps', plausible: true },
  { tag: 'rigid100', kmh: 100, damage: 'realistic' },
  { tag: 'rigid150', kmh: 150, damage: 'realistic', expect: 'heavy' },
  { tag: 'rigid56-30deg', kmh: 56, angle: 30, damage: 'realistic' },
  { tag: 'rigid56-dramatic', kmh: 56, damage: 'dramatic' },
  { tag: 'rigid100-dramatic', kmh: 100, damage: 'dramatic', expect: 'dramatic' },
  { tag: 'brick56', kmh: 56, barrier: 'brick', damage: 'realistic' },
  { tag: 'brick56-dramatic', kmh: 56, barrier: 'brick', damage: 'dramatic' },
];
const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const jobs = Number(option('--jobs')) || Math.max(1, Math.min(12, require('os').availableParallelism() >> 1));
const shard = option('--shard'), [mine, shards] = shard ? shard.split('/').map(Number) : [0, 1];   // (a child's share: every shards-th scenario)
const filter = args[0];
if (!shard && jobs > 1) { runShards(); return; }
let failures = 0, seen = 0, ran = 0;
const want = (name) => (!filter || name.includes(filter)) && seen++ % shards === mine && ++ran > 0;

// the whole check as `jobs` processes, each with its share of the scenarios
function runShards() {
  const { spawn } = require('child_process'), t0 = Date.now();
  let left = jobs, bad = 0, ran = 0;
  for (let i = 0; i < jobs; i++) {
    const p = spawn(process.execPath, [__filename, ...(filter ? [filter] : []), '--shard', `${i}/${jobs}`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', (code) => {
      const end = /\n?(\d+) scenarios? run, (\d+) with problems\n$/.exec(out);
      if (end) { ran += +end[1]; bad += +end[2]; out = out.slice(0, end.index); }
      if (!end || (code !== 0) !== (+end[2] > 0)) { bad++; out += `\n=== process ${i} stopped early (exit code ${code}) PROBLEM\n`; }
      process.stdout.write(out);
      if (--left) return;
      console.log(`\n${ran} scenarios in ${((Date.now() - t0) / 1000).toFixed(0)} s, ${jobs} processes`);
      if (!ran) { bad++; console.log(`no scenario's name contains "${filter}"`); }
      console.log(bad ? `${bad} scenario(s) with problems` : 'all scenarios ran without NaN, energy gain, missed contact or failed destruction checks');
      process.exit(bad ? 1 : 0);
    });
  }
}

function hasNaN(arr) { for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) return true; return false; }
function approachTo(V, kmh, angleDeg, massKg) {
  const speed = kmh / 3.6, ax = Phys.axles(V);
  const app = Guid.createApproach({ speed, angle: angleDeg * Math.PI / 180, massKg, wheelbase: ax.wheelbase, rearToCenter: -ax.rearX, length: V.length, width: V.width });
  const startGap = 0.01 + speed * 0.004;
  let steps = 0;
  while (app.gap() > startGap && steps < 120000) { app.step(0.001); steps++; }
  return app;
}
function energyProblems(res, problems) {
  const E = res.frames.energy, e0 = res.metrics.energyInitial;
  let minResidual = Infinity, maxResidual = -Infinity;
  for (const e of E) { minResidual = Math.min(minResidual, e.contactSolver); maxResidual = Math.max(maxResidual, e.contactSolver); }
  if (!res.contact) problems.push('no contact');
  if (hasNaN(res.pulse.ax) || hasNaN(res.frames.pos[res.frames.pos.length - 1])) problems.push('NaN in vehicle');
  if (minResidual < -0.03 * e0) problems.push(`energy gain ${(-minResidual / 1000).toFixed(1)} kJ`);
  return { minResidual, maxResidual };
}

// ---------------------------------------------------------------- lab car (the original baseline)
for (const sc of scenarios) {
  if (!want(sc.name)) continue;
  const massKg = MASS[sc.mass], speed = sc.kmh / 3.6, angle = sc.angle * Math.PI / 180;
  const C = Phys.CAR, ax = Phys.axles();
  const app = Guid.createApproach({ speed, angle, massKg, wheelbase: ax.wheelbase, rearToCenter: -ax.rearX, length: C.length, width: C.width });
  const startGap = 0.01 + speed * 0.004;
  let steps = 0;
  while (app.gap() > startGap && steps < 120000) { app.step(0.001); steps++; }
  const st = app.state;
  const t0 = Date.now();
  const sim = Phys.createImpactSim({
    massKg, stiffness: sc.stiff, barrier: sc.barrier, wallStrength: sc.wall,
    pose: app.pose(), speed: st.v, yawRate: st.yawRate,
  });
  sim.advance(1e9);
  const res = sim.finalize();
  const simMs = Date.now() - t0;
  const m = res.metrics;
  const E = res.frames.energy, e0 = m.energyInitial, eEnd = E[E.length - 1];
  const problems = [];
  const { minResidual, maxResidual } = energyProblems(res, problems);

  console.log(`\n=== ${sc.name}  (${sc.kmh} km/h, ${sc.angle} deg, ${massKg} kg, ${sc.stiff}, ${sc.barrier}${sc.wall ? '/' + sc.wall : ''})`);
  console.log(`approach: ${(st.t).toFixed(2)} s, v at handoff ${(st.v * 3.6).toFixed(1)} km/h, cross-track ${(st.crossTrack * 100).toFixed(1)} cm, heading err ${(st.headingError * 180 / Math.PI).toFixed(2)} deg`);
  console.log(`impact sim: ${simMs} ms wall clock, ${res.frames.t.length} frames, T0 ${(res.T0 * 1000).toFixed(1)} ms, end ${res.tEnd.toFixed(2)} s`);
  console.log(`vehicle: peak cabin decel ${m.peakDecelG.toFixed(1)} g, dV ${(m.deltaV * 3.6).toFixed(1)} km/h, rebound ${(m.rebound * 3.6).toFixed(1)} km/h, exit ${(m.exitSpeed * 3.6).toFixed(1)} km/h, time to stop ${m.timeToStop >= 0 ? (m.timeToStop * 1000).toFixed(0) + ' ms' : 'n/a'}`);
  console.log(`         max crush ${(m.maxCrush * 1000).toFixed(0)} mm, residual ${(m.residualCrush * 1000).toFixed(0)} mm, intrusion ${(m.maxIntrusion * 1000).toFixed(0)} mm`);
  const pct = (v) => (100 * v / e0).toFixed(1) + '%';
  console.log(`energy (E0 ${(e0 / 1000).toFixed(1)} kJ): carKE ${pct(eEnd.carKinetic)}, debrisKE ${pct(eEnd.debrisKinetic)}, plastic ${pct(eEnd.plastic)}, elastic ${pct(eEnd.elastic)}, fracture ${pct(eEnd.fracture)}, friction ${pct(eEnd.friction)}, potential ${pct(eEnd.potential)}, contact+solver ${pct(eEnd.contactSolver)} (range ${pct(minResidual)}..${pct(maxResidual)})`);
  if (res.wall) {
    const last = res.frames.bricks[res.frames.bricks.length - 1], first = res.frames.bricks[0];
    let moved = 0;
    for (let b = 0; b < res.wall.nb; b++) {
      const d = Math.hypot(last[7 * b] - first[7 * b], last[7 * b + 1] - first[7 * b + 1], last[7 * b + 2] - first[7 * b + 2]);
      if (d > 0.05) moved++;
    }
    const breaks = res.events.filter(e => e.type === 'break').reduce((s, e) => s + e.count, 0);
    console.log(`wall: ${moved}/${res.wall.nb} bricks displaced > 5 cm, ${breaks} bonds broken`);
  }
  for (const [label, opts] of [['belt+bag', { belt: true, airbag: true }], ['belt only', { belt: true, airbag: false }], ['unbelted+bag', { belt: false, airbag: true }], ['none', { belt: false, airbag: false }]]) {
    const o = Occ.simulate(res.pulse, Object.assign({ cabin: res.cabin || (res.cabin = Phys.cabinInput(res, 0)) }, opts)), q = o.metrics;
    if (hasNaN(o.headAx) || !Number.isFinite(q.hic15)) problems.push('NaN in occupant ' + label);
    console.log(`  ${label.padEnd(13)} HIC15 ${q.hic15.toFixed(0).padStart(5)}  head ${q.headPeakG.toFixed(0).padStart(4)} g  chest3ms ${q.chest3ms.toFixed(1).padStart(5)} g  defl ${q.chestDeflMm.toFixed(1).padStart(5)} mm  VC ${q.vc.toFixed(2)}  Nij ${q.nij.toFixed(2)} (${q.nijMode})  tension ${(q.neckTension / 1000).toFixed(2)} kN  pelvis ${q.pelvisPeakG.toFixed(0)} g  fire ${o.tFire >= 0 ? ((o.tFire - res.T0) * 1000).toFixed(1) + ' ms' : 'no'}`);
  }
  if (problems.length) { failures++; console.log('  PROBLEMS: ' + problems.join('; ')); }
}
// Standing-wall check: every brick awake, no car contact. A wall that can't hold itself up
// (e.g. joints that act as ball joints) drifts or breaks here.
if (want('wall-stands')) {
  const sim = Phys.createImpactSim({ massKg: 1500, stiffness: 'standard', barrier: 'brick', wallStrength: 'weak', pose: { x: -60, z: 0, heading: 0 }, speed: 0, wakeAll: true });
  const p0 = [], pos = [0, 0, 0], q = [0, 0, 0, 0];
  for (let b = 0; b < sim.nb; b++) { sim.brickPose(b, pos, q); p0.push(pos.slice()); }
  sim.advance(1e9);
  const res = sim.finalize();
  let maxd = 0;
  for (let b = 0; b < sim.nb; b++) { sim.brickPose(b, pos, q); maxd = Math.max(maxd, Math.hypot(pos[0] - p0[b][0], pos[1] - p0[b][1], pos[2] - p0[b][2])); }
  const breaks = res.events.filter(e => e.type === 'break').length;
  const ok = maxd < 0.005 && breaks === 0;
  console.log(`\n=== wall-stands (weak mortar, all bricks awake, no car): max brick drift ${(maxd * 1000).toFixed(2)} mm, ${breaks} breaks ${ok ? 'OK' : 'PROBLEM'}`);
  if (!ok) failures++;
}

// ---------------------------------------------------------------- imported cars
const short = (name) => name.replace(/^(DEFORM_|BREAKAWAY_|BRITTLE_|RIGID_Mech_)/, '');
function crash(V, sc, extra) {
  const app = approachTo(V, sc.kmh, sc.angle || 0, V.massKg), st = app.state;
  const t0 = Date.now();
  const sim = Phys.createImpactSim(Object.assign({
    vehicle: V, massKg: V.massKg, stiffness: 'standard', barrier: sc.barrier || 'rigid', wallStrength: 'standard', damage: sc.damage,
    pose: app.pose(), speed: st.v, yawRate: st.yawRate, checkSpawns: true,
  }, extra || {}));
  sim.advance(1e9);
  const res = sim.finalize();
  res.simMs = Date.now() - t0;
  return res;
}
for (const key of Veh.keys.filter(k => k !== 'lab')) {
  const V = Veh.get(key);
  for (const sc of carScenarios) {
    const name = `${key}-${sc.tag}`;
    if (!want(name)) continue;
    const res = crash(V, sc), m = res.metrics, problems = [];
    const { minResidual } = energyProblems(res, problems);
    for (const c of res.spawnChecks) {
      if (c.dP > 1e-9 * Math.max(1, c.P)) problems.push(`momentum changed by ${c.dP.toExponential(2)} at ${short(c.name)}`);
      if (Math.abs(c.dE) > 1) problems.push(`energy changed by ${c.dE.toFixed(2)} J at ${short(c.name)}`);
    }
    const parts = res.debris.filter(d => d.kind === 'part'), wheels = res.debris.filter(d => d.kind === 'wheel');
    const panes = res.glass.filter(g => g.t >= 0 && !g.lamp), bursts = res.bursts.filter(b => b.t >= 0);
    if (sc.expect === 'intact' && (res.debris.length || bursts.length)) problems.push('parts came off or a tyre burst at 30 km/h');
    if (sc.expect === 'keeps' && res.debris.length) problems.push('parts came off in a realistic 56 km/h test');
    if (sc.expect === 'heavy' && (!parts.length || !bursts.some(b => b.key[0] === 'F'))) problems.push('no panel off or no front tyre burst at 150 km/h');
    if (sc.expect === 'dramatic' && (res.debris.length < 3 || !panes.length)) problems.push('fewer than 3 parts off or no pane broken (Dramatic, 100 km/h)');
    if (sc.plausible && (m.maxCrush < 0.3 || m.maxCrush > 0.9 || m.peakDecelG < 25 || m.peakDecelG > 80)) problems.push('crush or peak deceleration outside 300-900 mm / 25-80 g');
    const o = Occ.simulate(res.pulse, { belt: true, airbag: true, interior: V.interior, cabin: Phys.cabinInput(res, 0) }), q = o.metrics;
    if (hasNaN(o.headAx) || !Number.isFinite(q.hic15)) problems.push('NaN in occupant');
    const e0 = m.energyInitial, eEnd = res.frames.energy[res.frames.energy.length - 1], pct = (v) => (100 * v / e0).toFixed(1) + '%';
    console.log(`\n=== ${name}  (${sc.kmh} km/h, ${sc.angle || 0} deg, ${V.massKg} kg, ${sc.barrier || 'rigid'}, ${sc.damage})`);
    console.log(`impact sim: ${res.simMs} ms; peak ${m.peakDecelG.toFixed(1)} g, dV ${(m.deltaV * 3.6).toFixed(1)} km/h, crush ${(m.maxCrush * 1000).toFixed(0)} mm, intrusion ${(m.maxIntrusion * 1000).toFixed(0)} mm; HIC15 ${q.hic15.toFixed(0)}, chest ${q.chest3ms.toFixed(1)} g, Nij ${q.nij.toFixed(2)} (belt + airbag)`);
    console.log(`energy: plastic ${pct(eEnd.plastic)}, fracture ${pct(eEnd.fracture)}, debris KE ${pct(eEnd.debrisKinetic)}, contact+solver ${pct(eEnd.contactSolver)} (min ${pct(minResidual)})`);
    console.log(`came off: ${res.debris.map(d => short(d.name) + (d.key || '') + ' ' + ((d.t - res.T0) * 1000).toFixed(0) + ' ms').join(', ') || 'nothing'}`);
    console.log(`glass: ${res.glass.filter(g => g.t >= 0).map(g => short(g.name) + (g.laminated ? ' cracked' : '') + ' (' + g.cause + ')').join(', ') || 'intact'}; tyres burst: ${bursts.map(b => b.key).join(', ') || 'none'}; spawn checks ${res.spawnChecks.length}`);
    if (problems.length) { failures++; console.log('  PROBLEMS: ' + problems.join('; ')); }
  }

  // standing still: nothing may come off, break or drift
  if (want(`${key}-stands`)) {
    const sim = Phys.createImpactSim({ vehicle: V, massKg: V.massKg, stiffness: 'standard', barrier: 'rigid', pose: { x: -60, z: 0, heading: 0 }, speed: 0, minDuration: 1.0 });
    sim.advance(1e9);
    const res = sim.finalize(), P = res.frames.pos, a = P[Math.min(P.length - 1, Math.round(P.length * 0.5))], b = P[P.length - 1];
    let drift = 0;
    for (let i = 0; i < a.length; i++) drift = Math.max(drift, Math.abs(b[i] - a[i]));
    const broken = res.glass.filter(g => g.t >= 0).length, bursts = res.bursts.filter(x => x.t >= 0).length;
    const ok = !res.debris.length && !broken && !bursts && drift < 0.005;
    console.log(`\n=== ${key}-stands (parked 1 s): ${res.debris.length} parts off, ${broken} panes broken, ${bursts} bursts, node drift over the last 0.5 s ${(drift * 1000).toFixed(2)} mm ${ok ? 'OK' : 'PROBLEM'}`);
    if (!ok) failures++;
  }
  // coasting at 30 km/h with nothing to hit: the wheels must roll, not slide
  if (want(`${key}-coast`)) {
    const v0 = 30 / 3.6;
    const sim = Phys.createImpactSim({ vehicle: V, massKg: V.massKg, stiffness: 'standard', barrier: 'rigid', pose: { x: -80, z: 0, heading: 0 }, speed: v0, minDuration: 0.8 });
    sim.advance(1e9);
    const res = sim.finalize(), vEnd = res.pulse.vLong[res.pulse.n - 1], loss = 1 - vEnd / v0;
    const ok = !res.debris.length && loss < 0.05 && loss > -0.01;
    console.log(`=== ${key}-coast (30 km/h, 0.8 s): speed loss ${(loss * 100).toFixed(2)}%, ${res.debris.length} parts off ${ok ? 'OK' : 'PROBLEM'}`);
    if (!ok) failures++;
  }
  // a free wheel spinning at 130 rad/s, tilted 5 degrees, high above the ground for 2 s
  if (want(`${key}-freewheel`)) {
    const sim = Phys.createImpactSim({ vehicle: V, massKg: V.massKg, stiffness: 'standard', barrier: 'rigid', pose: { x: -80, z: 0, heading: 0 }, speed: 0, minDuration: 2.0 });
    const tilt = 5 * Math.PI / 180, w = 130;
    const b = sim.testWheel('RL', [-80, 40, 0], [0, 0, 0], [0, w * Math.sin(tilt), -w * Math.cos(tilt)]);
    const s0 = sim.bodyState(b);
    sim.advance(1e9);
    const s1 = sim.bodyState(b);
    const L0 = Math.hypot(...s0.omega) * s0.inertia, L1 = Math.hypot(...s1.omega) * s1.inertia;
    const k0 = 0.5 * s0.inertia * (s0.omega[0] ** 2 + s0.omega[1] ** 2 + s0.omega[2] ** 2), k1 = 0.5 * s1.inertia * (s1.omega[0] ** 2 + s1.omega[1] ** 2 + s1.omega[2] ** 2);
    const dL = Math.abs(L1 / L0 - 1), dK = Math.abs(k1 / k0 - 1), ok = dL < 0.005 && dK < 0.005 && s1.pos[1] > 0;
    console.log(`=== ${key}-freewheel (130 rad/s, 5 deg tilt, 2 s): angular momentum drift ${(dL * 100).toFixed(3)}%, spin energy drift ${(dK * 100).toFixed(3)}% ${ok ? 'OK' : 'PROBLEM'}`);
    if (!ok) failures++;
  }
  // a wheel dropped while sliding at 8 m/s: it must end up rolling (or at rest), not sliding or sinking
  if (want(`${key}-dropwheel`)) {
    const sim = Phys.createImpactSim({ vehicle: V, massKg: V.massKg, stiffness: 'standard', barrier: 'rigid', pose: { x: -80, z: 0, heading: 0 }, speed: 0, minDuration: 2.0 });
    const R = V.wheelRadius;
    const b = sim.testWheel('RL', [-90, R + 0.3, 5], [8, 0, 0], [0, 0, 0]);
    sim.advance(1e9);
    const s = sim.bodyState(b);
    // contact-point velocity v + w x (-R up)
    const slip = Math.hypot(s.vel[0] + s.omega[2] * R, s.vel[1], s.vel[2] - s.omega[0] * R);
    const ok = slip < 0.1 && s.pos[1] > 0.8 * R && s.pos[1] < 1.2 * R;
    console.log(`=== ${key}-dropwheel (dropped sliding at 8 m/s): after 2 s speed ${Math.hypot(...s.vel).toFixed(2)} m/s, contact slip ${slip.toFixed(3)} m/s, hub height ${s.pos[1].toFixed(3)} m ${ok ? 'OK' : 'PROBLEM'}`);
    if (!ok) failures++;
  }
}
// half the time step: the same parts must come off, at about the same times (within 5 ms: their
// strains differ by 2-5% between the two step sizes, which moves a gradual threshold crossing by a
// few milliseconds)
if (Veh.specs.lexus && want('lexus-halfstep')) {
  const V = Veh.get('lexus'), sc = { kmh: 100, damage: 'realistic' };
  const a = crash(V, sc), b = crash(V, sc, { dtScale: 0.5 });
  const list = (r) => r.debris.map(d => short(d.name) + (d.key || '')).sort().join(',');
  const times = (r) => Object.fromEntries(r.debris.map(d => [short(d.name) + (d.key || ''), (d.t - r.T0) * 1000]));
  const ta = times(a), tb = times(b);
  let worst = 0;
  for (const k in ta) if (k in tb) worst = Math.max(worst, Math.abs(ta[k] - tb[k]));
  const ok = list(a) === list(b) && worst <= 5;
  console.log(`\n=== lexus-halfstep (100 km/h, dt and dt/2): ${list(a) || 'nothing'} vs ${list(b) || 'nothing'}, largest time difference ${worst.toFixed(1)} ms ${ok ? 'OK' : 'PROBLEM'}`);
  if (!ok) failures++;
}
// destruction on vs off: losing the panels must not change the pulse the dummy feels much
// (56 km/h Dramatic, where the bumper and hood come off at a survivable severity)
if (Veh.specs.lexus && want('lexus-onoff')) {
  const V = Veh.get('lexus'), off = Object.assign({}, V, { parts: null, hubs: null }), sc = { kmh: 56, damage: 'dramatic' };
  const a = crash(V, sc), b = crash(off, sc);
  const qa = Occ.simulate(a.pulse, { belt: true, airbag: true, interior: V.interior }).metrics, qb = Occ.simulate(b.pulse, { belt: true, airbag: true, interior: V.interior }).metrics;
  const dg = Math.abs(a.metrics.peakDecelG / b.metrics.peakDecelG - 1), dh = Math.abs(qa.hic15 / qb.hic15 - 1);
  const ok = dg < 0.03 && dh < 0.03;
  console.log(`=== lexus-onoff (56 km/h Dramatic, destruction on vs off): peak ${a.metrics.peakDecelG.toFixed(1)} vs ${b.metrics.peakDecelG.toFixed(1)} g (${(dg * 100).toFixed(1)}%), HIC ${qa.hic15.toFixed(0)} vs ${qb.hic15.toFixed(0)} (${(dh * 100).toFixed(1)}%) ${ok ? 'OK' : 'PROBLEM'}`);
  if (!ok) failures++;
}
// ---------------------------------------------------------------- crash labs
// Each check is the claim the lab makes: if the physics stops showing it, the check fails.
const WL = require(path.join(__dirname, '../js/whiplash.js'));
const PED = require(path.join(__dirname, '../js/pedestrian.js'));
function labCheck(name, ok, detail) {
  console.log(`=== lab-${name}: ${detail} ${ok ? 'OK' : 'PROBLEM'}`);
  if (!ok) failures++;
}
const residualOk = (res) => { const p = []; energyProblems(res, p); return p; };
const maxMeasure = (res, u, nm, axis, sign) => { const M = res.units[u].measure, q = M.names.indexOf(nm); let m = -Infinity; for (const f of M.frames) m = Math.max(m, sign * f[3 * q + axis]); return m; };
if (Veh.specs.lexus && want('lab-overlap')) {
  const V = Veh.get('lexus'), W = V.width, run = (ov, honeycomb) => {
    const app = approachTo(V, 64, 0, V.massKg), st = app.state, face = honeycomb ? Phys.HONEYCOMB.main.depth + Phys.HONEYCOMB.bumper.depth : 0;
    while (app.gap() > 0.01 + st.v * 0.004 + face) app.step(0.001);
    const sim = Phys.createImpactSim({ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', barrier: 'offset', measure: true, structure: { footwell: true },
      offset: { zEdge: -W / 2 + ov * W, side: -1, width: 1, height: 1.5, edgeRadius: honeycomb ? 0 : 0.15, honeycomb }, pose: app.pose(), speed: st.v, yawRate: st.yawRate });
    sim.advance(1e9);
    return sim.finalize();
  };
  const mod = run(0.4, true), small = run(0.25, false), pm = residualOk(mod).concat(residualOk(small));
  const H = mod.offset.honeycomb, last = H.frames[H.frames.length - 1];
  let crush = 0; for (const c of last) crush = Math.max(crush, c);
  const hm = maxMeasure(mod, 0, 'hinge', 0, -1), hs = maxMeasure(small, 0, 'hinge', 0, -1);
  labCheck('overlap', !pm.length && crush > 0.05 && crush <= 0.54 && hs > hm,
    `40% honeycomb: peak ${mod.metrics.peakDecelG.toFixed(1)} g, honeycomb crushed ${(crush * 100).toFixed(0)} cm, hinge pillar ${(hm * 100).toFixed(1)} cm; 25% rigid: peak ${small.metrics.peakDecelG.toFixed(1)} g, hinge pillar ${(hs * 100).toFixed(1)} cm (must be more)${pm.length ? '; ' + pm.join('; ') : ''}`);
  // the 3D dummy in the small overlap: the toe pan comes back (the cabin moving, from cabinInput)
  // and must push the driver's left foot back, which a fixed cabin doesn't
  const cab = Phys.cabinInput(small, 0), q = cab.names.indexOf('toe');
  let toe = 0;
  for (let k = 0; k < cab.t.length; k++) toe = Math.max(toe, Math.hypot(...[0, 1, 2].map(c => cab.p[3 * (k * cab.np + q) + c] - cab.p[3 * q + c])));
  const occ = (cabin) => Occ.simulate(small.pulse, { belt: true, airbag: true, interior: V.interior, cabin });
  const fixed = occ(null), moving = occ(cab), i = 3 * Occ.PARTICLES.AL, end = Math.round((small.T0 + 0.15) / (fixed.dt * fixed.poseEvery));
  let pushed = 0;   // how much further back the left foot is with the cabin moving, at the same moment, in the 150 ms after contact
  for (let p = 0; p <= end && p * fixed.poseStride < fixed.pose.length; p++) pushed = Math.max(pushed, fixed.pose[p * fixed.poseStride + i] - moving.pose[p * moving.poseStride + i]);
  labCheck('overlap-occupant', Number.isFinite(moving.metrics.hic15) && toe > 0.08 && pushed > 0.05,
    `25% rigid: toe pan back ${(toe * 100).toFixed(1)} cm, left foot ${(pushed * 100).toFixed(1)} cm further back than with a fixed cabin (must be over 5 cm); femur ${(moving.metrics.femur / 1000).toFixed(2)} vs ${(fixed.metrics.femur / 1000).toFixed(2)} kN, HIC15 ${moving.metrics.hic15.toFixed(0)} vs ${fixed.metrics.hic15.toFixed(0)}`);
  // the tibia index is worse without a belt or airbag (the knees go further forward); the arms keep
  // their length, start with both hands on the wheel on their own sides and are thrown off it
  const loose = Occ.simulate(small.pulse, { belt: false, airbag: false, interior: V.interior, cabin: cab }).metrics.tibiaIndex, ti = moving.metrics.tibiaIndex, PT = Occ.PARTICLES;
  let stretch = 0, thrown = 0;
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), start = Occ.poseAt(moving, 0);
  for (let p = 0; p * moving.poseStride < moving.pose.length; p++) {
    const s = Occ.poseAt(moving, p * moving.dt * moving.poseEvery);
    for (const [k, sh] of [[0, PT.SHL], [6, PT.SHR]]) {
      const e = s.arms.subarray(k, k + 3), h = s.arms.subarray(k + 3, k + 6);
      stretch = Math.max(stretch, Math.abs(gap(e, s.p3.subarray(3 * sh, 3 * sh + 3)) - 0.29), Math.abs(gap(e, h) - 0.29));
      thrown = Math.max(thrown, Math.hypot(...[0, 1, 2].map(c => h[c] - s.hub[c] - start.arms[k + 3 + c])));
    }
  }
  const across = start.arms[11] - start.arms[5];   // right hand to the right of the left one
  labCheck('overlap-limbs', ti > 0.02 && loose > ti && stretch < 0.01 && across > 0.2 && thrown > 0.1,
    `25% rigid: tibia index ${ti.toFixed(2)}, unrestrained ${loose.toFixed(2)} (must be more); arms stretch at most ${(stretch * 1000).toFixed(1)} mm (10), hands ${(across * 100).toFixed(0)} cm apart on the wheel, thrown up to ${(thrown * 100).toFixed(0)} cm off it (at least 10)`);
}
if (Veh.specs.lexus && want('lab-multi')) {
  const lab = Veh.get('lab'), lex = Veh.get('lexus');
  const run = (A, mA, B, mB, kmh) => {
    const fa = A.xMin + A.length, fb = B.xMin + B.length, v = kmh / 3.6, gap = 0.02 + 2 * v * 0.004;
    const sim = Phys.createImpactSim({ barrier: 'none', duration: 1.0, vehicles: [
      { vehicle: A, massKg: mA, stiffness: 'standard', damage: 'realistic', pose: { x: -gap / 2 - fa, z: 0, heading: 0 }, speed: v },
      { vehicle: B, massKg: mB, stiffness: 'standard', damage: 'realistic', pose: { x: gap / 2 + fb, z: 0, heading: Math.PI }, speed: v }] });
    sim.advance(1e9);
    return sim.finalize();
  };
  const eq = run(lex, 1950, lex, 1950, 56), mm = run(lab, 1200, lex, 2400, 64);
  const dv = (r, u) => r.units[u].metrics.deltaVVector, pr = residualOk(eq).concat(residualOk(mm));
  // momentum over the first 30 ms of contact (the tyres take little in that time)
  const E = mm.frames.energy, k0 = mm.frames.t.findIndex(t => t >= mm.T0), k1 = mm.frames.t.findIndex(t => t >= mm.T0 + 0.03);
  const p = (k) => Math.hypot(E[k].units[0].px + E[k].units[1].px, E[k].units[0].pz + E[k].units[1].pz), dp = Math.abs(p(k1) / p(k0) - 1);
  const ratio = dv(mm, 0) / dv(mm, 1), sym = Math.abs(dv(eq, 0) / dv(eq, 1) - 1);
  labCheck('multi', !pr.length && sym < 0.05 && ratio > 1.6 && ratio < 2.4 && dp < 0.02,
    `equal cars at 56 km/h: dV ${(dv(eq, 0) * 3.6).toFixed(1)} / ${(dv(eq, 1) * 3.6).toFixed(1)} km/h; 1,200 kg vs 2,400 kg at 64 km/h: dV ${(dv(mm, 0) * 3.6).toFixed(1)} / ${(dv(mm, 1) * 3.6).toFixed(1)} km/h (ratio ${ratio.toFixed(2)}, mass ratio 2), momentum change over 30 ms ${(dp * 100).toFixed(2)}%${pr.length ? '; ' + pr.join('; ') : ''}`);
}
if (Veh.specs.lexus && want('lab-side')) {
  const V = Veh.get('lexus'), H = V.hPoint, W = V.width;
  const run = (kind, steel) => {
    const units = [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: 0, z: 0, heading: 0 }, speed: 0, structure: { steel } }];
    const cfg = { barrier: kind === 'pole' ? 'pole' : 'none', measure: true, duration: 0.5, vehicles: units };
    if (kind === 'mdb') { const M = Veh.MDB; units.push({ vehicle: M, massKg: M.massKg, stiffness: 'standard', pose: { x: H[0] - 0.1, z: -W / 2 - 0.02 - (M.xMin + M.length), heading: Math.PI / 2 }, speed: 37 * 0.44704 }); }
    else { units[0].velocity = [0, -20 * 0.44704]; cfg.pole = { x: H[0] + 0.05, z: -W / 2 - Phys.POLE_RADIUS - 0.03 }; cfg.sled = true; }
    const sim = Phys.createImpactSim(cfg); sim.advance(1e9);
    return sim.finalize();
  };
  const mild = run('mdb', 'mild'), uhss = run('mdb', 'uhss'), pole = run('pole', 'uhss');
  const bp = (r) => maxMeasure(r, 0, 'bpillarMid', 2, 1) * 100, pr = residualOk(mild).concat(residualOk(uhss), residualOk(pole));
  const inp = Phys.sideInput(pole), on = Occ.simulateSide(inp, { curtain: true }).metrics, off = Occ.simulateSide(inp, { curtain: false }).metrics;
  const nan = [on.hic36, off.hic36, on.ribDeflMm].some(v => !Number.isFinite(v));
  labCheck('side', !pr.length && !nan && bp(mild) > 15 && bp(uhss) < 15 && on.hic36 < off.hic36,
    `barrier 37 mph: B-pillar ${bp(mild).toFixed(1)} cm mild (must exceed 15), ${bp(uhss).toFixed(1)} cm hot-stamped (must stay under); pole 20 mph: HIC36 ${on.hic36.toFixed(0)} with curtain, ${off.hic36.toFixed(0)} without, rib ${on.ribDeflMm.toFixed(1)} mm${pr.length ? '; ' + pr.join('; ') : ''}`);
}
if (want('lab-whiplash')) {
  const good = WL.simulate({ strikeMph: 20, backset: 0.04, height: -0.03 }).metrics, far = WL.simulate({ strikeMph: 20, backset: 0.10, height: -0.06 }).metrics, hard = WL.simulate({ strikeMph: 30, backset: 0.04, height: -0.03 }).metrics;
  const nan = [good, far, hard].some(m => !Number.isFinite(m.t1PeakG) || !Number.isFinite(m.nic));
  labCheck('whiplash', !nan && good.contactMs > 0 && good.contactMs <= 70 && good.t1PeakG <= 9.5 && far.contactMs > 70 && hard.t1PeakG > good.t1PeakG,
    `20 mph, 4 cm backset: contact ${good.contactMs.toFixed(0)} ms, T1 ${good.t1PeakG.toFixed(2)} g (must pass both); 10 cm backset: contact ${far.contactMs.toFixed(0)} ms (must be late); 30 mph: T1 ${hard.t1PeakG.toFixed(1)} g`);
}
if (want('lab-wheel')) {
  // no belt, no airbag: a head that goes over the steering wheel and drops in behind it must not be thrown
  // back out through the front. That showed as a jump of over 300 g from one 0.1 ms step to the next (a
  // head that hits the wheel or the glass from the front stays under 150)
  const out = [];
  let ok = true;
  for (const [name, V, kmh, angle] of [['lab car', Phys.CAR, 80, 30], ['lexus', Veh.specs.lexus && Veh.get('lexus'), 56, 0]]) {
    if (!V) continue;
    const res = crash(V, { kmh, angle, damage: 'realistic' });
    const o = Occ.simulate(res.pulse, { belt: false, airbag: false, interior: V.interior, cabin: Phys.cabinInput(res, 0) });
    let jump = 0;
    for (let i = 1; i < o.headAx.length; i++) jump = Math.max(jump, Math.hypot(o.headAx[i] - o.headAx[i - 1], o.headAy[i] - o.headAy[i - 1]) / 9.81);
    ok = ok && jump < 200 && o.metrics.headPeakG > 80;   // (and the wheel still stops it)
    out.push(`${name} ${kmh} km/h at ${angle} degrees: largest step ${jump.toFixed(0)} g (under 200), peak ${o.metrics.headPeakG.toFixed(0)} g (over 80), HIC15 ${o.metrics.hic15.toFixed(0)}`);
  }
  labCheck('wheel', ok, out.join('; '));
}
function halfStep(pulse) {   // the same pulse on twice as many samples
  const n = 2 * pulse.n - 1, out = Object.assign({}, pulse, { dt: pulse.dt / 2, n, i0: 2 * pulse.i0 });
  for (const k in pulse) if (pulse[k].length === pulse.n) out[k] = Float64Array.from({ length: n }, (_, i) => (pulse[k][i >> 1] + pulse[k][(i + 1) >> 1]) / 2);
  return out;
}
for (const key of Veh.keys) {   // (one scenario a car, so the processes share them)
  if (!want('lab-neck-' + key)) continue;
  // the neck's pull on the head in the slowest and hardest crashes, head on and at 30 degrees, with every mix
  // of belt and airbag. A numerical fault shows as a load that changes with the time step (those reached
  // 30-400 kN), so the largest is run again at half the step. The bound is not a load a neck survives: this
  // one is a rigid link that cannot break
  const V = Veh.get(key), top = { kN: 0 };
  for (const kmh of [40, 90]) for (const angle of [0, 30]) {
    const res = crash(V, { kmh, angle, damage: 'realistic' }, { duration: 0.2 }), cabin = Phys.cabinInput(res, 0);
    for (const [belt, airbag] of [[false, false], [false, true], [true, false], [true, true]]) {
      const o = Occ.simulate(res.pulse, { belt, airbag, interior: V.interior, cabin });
      for (let i = 0; i < o.n; i++) {
        const kN = Math.hypot(o.neckFx[i], o.neckFz[i]) / 1000;
        if (kN > top.kN || !Number.isFinite(kN)) Object.assign(top, { kN, again: () => Occ.simulate(halfStep(res.pulse), { belt, airbag, interior: V.interior, cabin }), run: `${kmh} km/h at ${angle} degrees, ${belt ? 'belt' : 'no belt'}, ${airbag ? 'airbag' : 'no airbag'}` });
      }
    }
  }
  const h = top.again(), half = h.neckFx.reduce((m, x, i) => Math.max(m, Math.hypot(x, h.neckFz[i]) / 1000), 0);
  labCheck('neck-' + key, top.kN < 40 && Math.abs(half / top.kN - 1) < 0.15, `largest neck force ${top.kN.toFixed(1)} kN (under 40), ${half.toFixed(1)} at half the time step (within 15%): ${top.run}`);
}
if (Veh.specs.lexus && want('lab-restraint')) {
  const V = Veh.get('lexus'), res = crash(V, { kmh: 56, damage: 'realistic' });
  const cabin = Phys.cabinInput(res, 0), q = (o) => Occ.simulate(res.pulse, Object.assign({ interior: V.interior, cabin }, o));
  const none = q({ belt: false, airbag: false }), belt = q({ belt: true, airbag: false, pretensioner: false, loadLimiter: false }), full = q({ belt: true, airbag: true });
  const org = Occ.organs(full, res.pulse), ph = org.phases;
  const ok = none.metrics.hic15 > belt.metrics.hic15 && belt.metrics.hic15 > full.metrics.hic15 && Number.isFinite(org.brainMaxMm) && ph[0].t0 < ph[1].t0 && ph[1].t0 >= 0;
  labCheck('restraint', ok, `HIC15 unbelted ${none.metrics.hic15.toFixed(0)} > belt ${belt.metrics.hic15.toFixed(0)} > belt + limiter + airbags ${full.metrics.hic15.toFixed(0)}; collisions start at ${ph.map(p => ((p.t0 - res.T0) * 1000).toFixed(0)).join(' / ')} ms; brain ${org.brainMaxMm.toFixed(1)} mm, heart ${org.heartMaxMm.toFixed(1)} mm`);
}
if (Veh.specs.lexus && want('lab-pedestrian')) {
  const V = Veh.get('lexus'), kmh = 25 * 1.609344;
  const aeb = PED.simulate({ kmh, target: 'adult', aeb: true, bumper: 'foam', vehicle: V }), off = PED.simulate({ kmh, target: 'adult', aeb: false, bumper: 'foam', vehicle: V });
  const fast = PED.simulate({ kmh: 37 * 1.609344, target: 'adult', aeb: true, bumper: 'foam', vehicle: V });
  const m = off.impact && off.impact.metrics, c = off.compare && off.compare.impact.metrics;
  const nan = !m || [m.hic15, m.tibiaPeakG, m.kneeDeg, c.tibiaPeakG].some(v => !Number.isFinite(v));
  labCheck('pedestrian', !aeb.plan.impact && !nan && m.tibiaPeakG < c.tibiaPeakG && fast.plan.impact && fast.plan.impact.v < 37 * 0.44704 * 0.6,
    `25 mph adult: avoided with AEB (stopped ${aeb.plan.distLeft.toFixed(1)} m short); without, HIC ${m ? m.hic15.toFixed(0) : 'NaN'}, leg ${m ? m.tibiaPeakG.toFixed(0) : 'NaN'} g foam vs ${c ? c.tibiaPeakG.toFixed(0) : 'NaN'} g steel; 37 mph with AEB: impact at ${fast.plan.impact ? (fast.plan.impact.v / 0.44704).toFixed(1) : '-'} mph`);
}
// ---------------------------------------------------------------- world obstacles (the Race game)
// barrier 'world': boxes and cylinders anywhere, at any angle. The checks: one cylinder is exactly
// the pole; a box wall behaves like the rigid barrier, and the same at another angle; the glass
// found while the run goes on (scanGlass) is exactly what finalize finds; a fast two-car crash
// among obstacles stays sound.
if (Veh.specs.lexus && want('world')) {
  const crypto = require('crypto'), V = Veh.get('lexus'), H = V.hPoint, W = V.width, R = Phys.POLE_RADIUS;
  const hash = (r) => { const h = crypto.createHash('sha1'); for (const p of r.frames.pos) h.update(Buffer.from(p.buffer, p.byteOffset, p.byteLength)); h.update(JSON.stringify(r.glass)); h.update(JSON.stringify(r.events)); h.update(JSON.stringify(r.metrics)); return h.digest('hex'); };
  const check = (name, ok, detail) => { console.log(`=== ${name}: ${detail} ${ok ? 'OK' : 'PROBLEM'}`); if (!ok) failures++; };
  const run = (cfg) => { const sim = Phys.createImpactSim(cfg); sim.advance(1e9); return sim.finalize(); };
  // one cylinder = the pole
  const side = (barrier) => { const px = H[0] + 0.05, pz = -W / 2 - R - 0.03, cfg = { barrier, measure: true, duration: 0.5, sled: true,
    vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: 0, z: 0, heading: 0 }, speed: 0, velocity: [0, -20 * 0.44704], structure: { steel: 'mild' } }] };
    if (barrier === 'pole') cfg.pole = { x: px, z: pz }; else cfg.world = { cyls: [{ x: px, z: pz, r: R, height: 3 }] };
    return run(cfg); };
  const hp = hash(side('pole')), hw = hash(side('world'));
  check('world-pole', hp === hw, `a world of one 254 mm cylinder and the pole test: ${hp === hw ? 'identical' : 'different'} frames, glass, events and metrics`);
  // a box wall against the rigid barrier, head-on and with the whole scene turned 30 degrees
  const app = approachTo(V, 56, 0, V.massKg), pose = app.pose(), st = app.state;
  const base = { vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', speed: st.v, yawRate: st.yawRate };
  const rigid = run(Object.assign({ barrier: 'rigid', pose }, base));
  const turned = (th) => { const c = Math.cos(th), s = Math.sin(th), rot = (x, z) => [x * c - z * s, x * s + z * c], p = rot(pose.x, pose.z), w = rot(1.5, 0);
    return run(Object.assign({ barrier: 'world', world: { boxes: [{ x: w[0], z: w[1], hx: 1.5, hz: 9, angle: th, height: 3 }] }, pose: { x: p[0], z: p[1], heading: pose.heading + th } }, base)); };
  const w0 = turned(0), w30 = turned(30 * Math.PI / 180), rel = (a, b) => Math.abs(a / b - 1);
  const pw = residualOk(w0).concat(residualOk(w30));
  check('world-wall', !pw.length && rel(w0.metrics.peakDecelG, rigid.metrics.peakDecelG) < 0.1 && rel(w0.metrics.maxCrush, rigid.metrics.maxCrush) < 0.1
    && rel(w30.metrics.peakDecelG, w0.metrics.peakDecelG) < 0.03 && rel(w30.metrics.maxCrush, w0.metrics.maxCrush) < 0.03,
    `Lexus 56 km/h: rigid barrier peak ${rigid.metrics.peakDecelG.toFixed(1)} g, crush ${(rigid.metrics.maxCrush * 1000).toFixed(0)} mm; box wall ${w0.metrics.peakDecelG.toFixed(1)} g, ${(w0.metrics.maxCrush * 1000).toFixed(0)} mm (within 10%); turned 30 degrees ${w30.metrics.peakDecelG.toFixed(1)} g, ${(w30.metrics.maxCrush * 1000).toFixed(0)} mm (within 3%)${pw.length ? '; ' + pw.join('; ') : ''}`);
  // live glass = finalize's glass: a Dramatic 100 km/h crash into a wall, and two cars among obstacles
  const live = (cfg) => { const sim = Phys.createImpactSim(cfg), got = [];
    while (!sim.done) { sim.advance(5); got.push(...sim.scanGlass(false).glass); }
    got.push(...sim.scanGlass(true).glass);
    const fin = sim.finalize().glass.filter(g => g.t >= 0), key = (g) => g.unit + g.name, srt = (a) => a.slice().sort((x, y) => key(x) < key(y) ? -1 : 1);
    return { same: JSON.stringify(srt(got)) === JSON.stringify(srt(fin)), n: fin.length, sim }; };
  const a100 = approachTo(V, 100, 0, V.massKg);
  const g1 = live(Object.assign({}, base, { damage: 'dramatic', speed: a100.state.v, yawRate: a100.state.yawRate, pose: a100.pose(), barrier: 'world', world: { boxes: [{ x: 1.5, z: 0, hx: 1.5, hz: 9, angle: 0, height: 3 }] } }));
  // two Lexus head-on at 160 km/h each, between a building corner and a lamp post
  const M = Veh.get('mustang'), v = 160 / 3.6, fa = V.xMin + V.length, fb = M.xMin + M.length, gap = 0.02 + 2 * v * 0.004, a = 0.25;
  const two = { barrier: 'world', duration: 1.2, world: { boxes: [{ x: 1, z: 4.5, hx: 6, hz: 2, angle: 0.1, height: 12 }], cyls: [{ x: -2, z: -2.6, r: 0.16, height: 6 }] },
    vehicles: [{ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: -gap / 2 - fa, z: 0, heading: 0 }, speed: v },
      { vehicle: M, massKg: M.massKg, stiffness: 'standard', damage: 'realistic', pose: { x: Math.cos(a) * (gap / 2 + fb), z: -Math.sin(a) * (gap / 2 + fb), heading: Math.PI - a }, speed: v }] };
  const g2 = live(two), r2 = g2.sim.finalize(), p2 = residualOk(r2);
  check('world-glass', g1.same && g2.same, `glass found during the run = at the end: Dramatic 100 km/h wall ${g1.n} panes ${g1.same ? 'same' : 'DIFFERENT'}; two cars ${g2.n} panes ${g2.same ? 'same' : 'DIFFERENT'}`);
  check('world-fast', !p2.length, `Lexus and Mustang head-on at 2 x 160 km/h beside a building and a lamp post: peak ${r2.units.map(u => u.metrics.peakDecelG.toFixed(0)).join(' / ')} g, ${r2.debris.length} parts off, back-off ${(r2.world.backOff * 1000).toFixed(1)} mm${p2.length ? '; ' + p2.join('; ') : ''}`);
  // the Destruction mode's options: a box that moves (a bus or tanker), a box with a roof, a car
  // that starts in the air. A tanker-sized box driven into a stopped car's side carries it off at
  // its own speed; a car into the side of one moving across is dragged along; a car started 2 m up,
  // nose-up, lands; one dropped onto a roof stays on it
  const unit = (o) => Object.assign({ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'realistic', yawRate: 0 }, o);
  const com = (F, k) => { const p = F.pos[k], nn = p.length / 3; let x = 0, y = 0, z = 0; for (let i = 0; i < nn; i++) { x += p[3 * i]; y += p[3 * i + 1]; z += p[3 * i + 2]; } return [x / nn, y / nn, z / nn]; };
  const kAt = (F, tt) => { let k = 0; while (k < F.t.length - 1 && F.t[k] < tt) k++; return k; };
  const velAt = (F, k) => { const a = com(F, k - 5), b = com(F, k), dt = F.t[k] - F.t[k - 5]; return [(b[0] - a[0]) / dt, (b[1] - a[1]) / dt, (b[2] - a[2]) / dt]; };
  const push = run({ barrier: 'world', duration: 0.6, minDuration: 0.6, world: { boxes: [{ x: 0, z: -4.5, hx: 6, hz: 1.25, angle: 0, height: 3.2, vx: 0, vz: 15, top: true }] },
    vehicles: [unit({ pose: { x: -V.xMin - V.length / 2, z: 0, heading: 0 }, velocity: [0, 0] })] });
  const drag = run({ barrier: 'world', duration: 0.8, world: { boxes: [{ x: 3.4, z: 0, hx: 1.25, hz: 6, angle: 0, height: 3.2, vx: 0, vz: 15, top: true }] },
    vehicles: [unit({ pose: { x: 3.4 - 1.25 - 0.45 - V.xMin - V.length, z: 0, heading: 0 }, velocity: [25, 0] })] });
  const air = run({ barrier: 'world', duration: 0.6, minDuration: 1.5, world: { boxes: [{ x: 30, z: 0, hx: 1, hz: 10, angle: 0, height: 3 }] },
    vehicles: [unit({ pose: { x: 0, z: 0, heading: 0 }, velocity: [20, 0], lift: 2, vy: -1, pitch: 0.25 })] });
  const roof = run({ barrier: 'world', duration: 0.3, minDuration: 1.5, world: { boxes: [{ x: 0, z: 0, hx: 6, hz: 1.4, angle: 0, height: 1.6, top: true }] },
    vehicles: [unit({ pose: { x: -V.xMin - V.length / 2, z: 0, heading: 0 }, velocity: [0, 0], lift: 2.5 })] });
  const vPush = velAt(push.frames, push.frames.t.length - 1)[2], vDrag = velAt(drag.frames, kAt(drag.frames, drag.T0 + 0.3))[2];
  const yAir0 = com(air.frames, 0)[1], yAir = com(air.frames, air.frames.t.length - 1)[1], yRoof = com(roof.frames, roof.frames.t.length - 1)[1];
  // energy: a car starting still has no kinetic energy to compare with, so the scale is the work the
  // box does on it or the height energy it starts with
  const pm = [];
  for (const [r, nm] of [[push, 'pushed'], [drag, 'dragged'], [air, 'jump'], [roof, 'roof']]) {
    const E = r.frames.energy, last = E[E.length - 1], scale = Math.max(r.metrics.energyInitial, last.pushed || 0, V.massKg * 9.81 * 2.5);
    const minR = Math.min(...E.map(e => e.contactSolver));
    if (minR < -0.03 * scale) pm.push(`${nm}: energy gain ${(-minR / 1000).toFixed(1)} kJ`);
    if (!r.contact) pm.push(`${nm}: no contact`);
    if (hasNaN(r.frames.pos[r.frames.pos.length - 1])) pm.push(`${nm}: NaN`);
  }
  // a takedown as the Race game starts it: tumbling, 0.35 m up, on flat road (its low wheels would
  // start in the road) and against a low, thin barrier (it comes down on it from above): no energy
  // from nowhere
  const tk = [], barrier = { boxes: [{ x: 3.2, z: 0, hx: 0.1, hz: 20, angle: -0.35, height: 0.8, top: true }] };
  for (const [nm, world] of [['open road', { boxes: [{ x: 30, z: 0, hx: 1, hz: 10, angle: 0, height: 3 }] }], ['barrier', barrier]]) for (const side of [-1, 1]) {
    const r = run({ barrier: 'world', world, duration: 0.8, minDuration: 0.6, vehicles: [unit({ damage: 'dramatic', pose: { x: -V.xMin - V.length, z: 0, heading: 0 }, velocity: [40, 0], lift: 0.35, vy: 6, roll: side * 0.5, pitch: -0.08, yawRate: side * 2.5 })] });
    const m = Math.min(...r.frames.energy.map(e => e.contactSolver)) / r.metrics.energyInitial;
    tk.push([nm, m, !(m > -0.01) || hasNaN(r.frames.pos[r.frames.pos.length - 1])]);
  }
  check('world-takedown', !tk.some(q => q[2]), `the energy gained: ${tk.map(([nm, m]) => `${nm} ${(-100 * m).toFixed(1)}%`).join(', ')} (under 1%)`);
  check('world-moving', !pm.length && Math.abs(vPush / 15 - 1) < 0.2 && vDrag > 0.3 * 15 && yAir0 > 2.5 && yAir < 1.3 && yRoof > 1.6 + 0.6 && yRoof < 1.6 + 1.1,
    `a box at 15 m/s into a car's side: the car leaves at ${vPush.toFixed(1)} m/s (within 20%); into the side of one crossing at 15 m/s: dragged to ${vDrag.toFixed(1)} m/s after 0.3 s (over 4.5); started 2 m up: centre ${yAir0.toFixed(2)} m, landed at ${yAir.toFixed(2)} m; dropped on a 1.6 m roof: rests at ${yRoof.toFixed(2)} m${pm.length ? '; ' + pm.join('; ') : ''}`);
}

// after the crash (js/fire.js): steam once the radiator is crushed; fire only when the engine is
// driven back toward the firewall, which a 56 km/h barrier test must not do and a 100 km/h one does
if (Veh.specs.lexus && want('fire')) {
  const Fire = require(path.join(__dirname, '../js/fire.js'));
  const V = Veh.get('lexus'), f56 = Fire.assess(crash(V, { kmh: 56, damage: 'realistic' }), 0), f100 = Fire.assess(crash(V, { kmh: 100, damage: 'realistic' }), 0);
  labCheck('fire', f56.steam && !f56.fire && f100.fire,
    `56 km/h: engine back ${(f56.engineBack * 100).toFixed(0)} cm, steam ${f56.steam}, fire ${f56.fire} (must be steam only); 100 km/h: engine back ${(f100.engineBack * 100).toFixed(0)} cm, fire ${f100.fire} (must burn; rule: ${Fire.ENGINE_BACK * 100} cm)`);
}

// loose parts and bricks against the car's body (physics.js hullContacts): 150 km/h Dramatic. Every
// sample point of every part is looked up in the deformed lattice, cell by cell (not the solver's own
// way): from 0.35 s after a part has come off, none of it is more than 25 cm inside the body, and at
// the end not more than 5 cm (without the contact the Lexus's hood spends a second 70 cm deep in the
// cabin). Bricks stop outside it.
{
  const hullCase = (name, V, cfg) => {
    if (!want(name)) return;
    const { G2, st } = (() => { const a = approachTo(V, 150, 0, V.massKg); return { G2: a.pose(), st: a.state }; })();
    const sim = Phys.createImpactSim(Object.assign({ vehicle: V, massKg: V.massKg, stiffness: 'standard', damage: 'dramatic', pose: G2, speed: st.v, yawRate: st.yawRate }, cfg));
    sim.advance(1e9);
    const r = sim.finalize(), car = r.units[0].car, T = r.frames.t, problems = residualOk(r);
    const local = r.debris.map(d => partPoints(V, car, d));
    let deep = -1, who = '', end = -1, last = '', bricks = 0, nearest = Infinity;
    for (let k = 0; k < T.length; k += 6) {
      const X = r.frames.pos[k], B = r.frames.bricks[k], at = (b, l) => { const w = turn(B.subarray(7 * b + 3, 7 * b + 7), l); return [w[0] + B[7 * b], w[1] + B[7 * b + 1], w[2] + B[7 * b + 2]]; };
      if (k % 12 === 0) r.debris.forEach((d, i) => { if (d.free !== null && T[k] > d.free + 0.35) for (const l of local[i]) { const e = hullDepth(car, X, at(d.body, l)); if (e > deep) { deep = e; who = short(d.name) + (d.key || ''); } } });
      if (k + 6 >= T.length) r.debris.forEach((d, i) => { if (d.free !== null) for (const l of local[i]) { const e = hullDepth(car, X, at(d.body, l)); if (e > end) { end = e; last = short(d.name) + (d.key || ''); } } });
      if (r.nbWall) {   // the windshield's middle, and the brick centres nearest to it
        const ws = Phys.embedPoint, id = new Int32Array(8), t = new Float64Array(3), w = [0, 0, 0], g = V.interior, H = V.hPoint;
        ws(car, H[0] + (g.wsA[0] + g.wsB[0]) / 2, H[1] + (g.wsA[1] + g.wsB[1]) / 2, 0, id, 0, t, 0, null); Phys.embeddedPos(X, id, 0, t, 0, w);
        for (let b = 0; b < r.nbWall; b++) { const p = at(b, [0, 0, 0]); nearest = Math.min(nearest, Math.hypot(p[0] - w[0], p[1] - w[1])  + Math.max(0, Math.abs(p[2] - w[2]) - V.width / 2)); if (hullDepth(car, X, p) > 0.12) bricks++; }
      }
    }
    if (deep > 0.25) problems.push(`${who} ${(deep * 100).toFixed(0)} cm inside the body`);
    if (end > 0.05) problems.push(`${last} ends ${(end * 100).toFixed(0)} cm inside the body`);
    if (bricks) problems.push(`${bricks} brick positions inside the body`);
    if (r.nbWall && nearest > 0.6) problems.push('no brick reached the windshield');
    if (problems.length) failures++;
    console.log(`=== ${name}: ${r.debris.length} parts off, ${deep > 0 ? `deepest inside the body ${(deep * 100).toFixed(0)} cm (${who})` : 'none inside the body'} 0.35 s after coming off and later (25 cm allowed), ${end > 0 ? `${(end * 100).toFixed(0)} cm (${last})` : 'none'} at the end (5 cm)${r.nbWall ? `; bricks came within ${(nearest * 100).toFixed(0)} cm of the windshield, ${bricks} got in` : ''} ${problems.length ? 'PROBLEM: ' + problems.join('; ') : 'OK'}`);
  };
  for (const key of ['lexus', 'mustang']) if (Veh.specs[key]) {
    hullCase(`${key}-hull`, Veh.get(key), { barrier: 'rigid' });
    hullCase(`${key}-hull-brick`, Veh.get(key), { barrier: 'brick', wallStrength: 'weak' });
  }
}
// hinges (physics.js openPart): at 100 km/h Dramatic the hood stands up about its rear edge before it
// breaks away. Measured from the recorded poses: its turn about the car's side axis, against the
// cabin's own, and how far its hinge line strays from the lattice while it hangs on it
for (const key of ['lexus', 'mustang']) if (Veh.specs[key] && want(`${key}-hinge`)) {
  const V = Veh.get(key), r = crash(V, { kmh: 100, damage: 'dramatic' }), car = r.units[0].car, d = r.debris.find(q => /Hood/.test(q.name)), F = r.frames, problems = [];
  const x0 = Math.min(...V.parts.find(p => p.name === d.name).samples.map(s => s[0])), id = new Int32Array(8), t = new Float64Array(3);
  const rear = V.parts.find(p => p.name === d.name).samples.filter(s => s[0] < x0 + 0.1), at = (X, s) => { const w = [0, 0, 0]; Phys.embedPoint(car, s[0], s[1], s[2], id, 0, t, 0, null); Phys.embeddedPos(X, id, 0, t, 0, w); return w; };
  const mean = (a) => [0, 1, 2].map(c => a.reduce((s, p) => s + p[c], 0) / a.length), back = [-d.quat[0], -d.quat[1], -d.quat[2], d.quat[3]];
  const m0 = mean(rear.map(s => at(d.X, s))), line = turn(back, m0.map((v, c) => v - d.pos[c]));
  let most = 0, stray = 0;
  for (let k = 0; k < F.t.length; k++) {
    if (F.t[k] < d.t || d.free === null || F.t[k] > d.free) continue;
    const o = 7 * d.body, q = F.bricks[k].subarray(o + 3, o + 7), ax = F.axes[k], f = turn(q, turn(back, [1, 0, 0])), h = turn(q, line).map((v, c) => v + F.bricks[k][o + c]), l = mean(rear.map(s => at(F.pos[k], s)));
    most = Math.max(most, (Math.atan2(f[1], f[0]) - Math.atan2(ax[4], ax[3])) * 180 / Math.PI);
    stray = Math.max(stray, Math.hypot(h[0] - l[0], h[1] - l[1], h[2] - l[2]));
  }
  if (d.free === null) problems.push('never breaks away');
  if (most < 45) problems.push('opens less than 45 degrees');
  if (stray > 0.05) problems.push('leaves its hinge line');
  if (problems.length) failures++;
  console.log(`=== ${key}-hinge: 100 km/h Dramatic: the hood comes loose at ${(d.t * 1000).toFixed(0)} ms, opens to ${most.toFixed(0)} degrees (at least 45) and breaks away ${d.free === null ? 'never' : `at ${(d.free * 1000).toFixed(0)} ms`}; its rear edge within ${(stray * 100).toFixed(1)} cm of its hinge line (5) ${problems.length ? 'PROBLEM: ' + problems.join('; ') : 'OK'}`);
}
function turn(q, v) { const [x, y, z, w] = q, a = 2 * (y * v[2] - z * v[1]), b = 2 * (z * v[0] - x * v[2]), c = 2 * (x * v[1] - y * v[0]); return [v[0] + w * a + y * c - z * b, v[1] + w * b + z * a - x * c, v[2] + w * c + x * b - y * a]; }
// a part's sample points (or a wheel's hub and rim) as offsets from its body's centre
function partPoints(V, car, d) {
  if (d.kind === 'wheel') { const out = [[0, 0, 0]]; for (let k = 0; k < 8; k++) for (const s of [-1, 1]) out.push([V.wheelRadius * Math.cos(k * Math.PI / 4), V.wheelRadius * Math.sin(k * Math.PI / 4), s * V.tireWidth / 2]); return out; }
  const id = new Int32Array(8), t = new Float64Array(3), w = [0, 0, 0], back = [-d.quat[0], -d.quat[1], -d.quat[2], d.quat[3]];
  return V.parts.find(p => p.name === d.name).samples.map((s) => { Phys.embedPoint(car, s[0], s[1], s[2], id, 0, t, 0, null); Phys.embeddedPos(d.X, id, 0, t, 0, w); return turn(back, [w[0] - d.pos[0], w[1] - d.pos[1], w[2] - d.pos[2]]); });
}
// how far world point p is inside the car's outline, carried by the deformed lattice X: found by
// looking in every cell (-1: outside)
function hullDepth(car, X, p) {
  const C = car.spec, { nx, ny, nz } = C, id = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < nx - 1; i++) for (let j = 0; j < ny - 1; j++) cell: for (let k = 0; k < nz - 1; k++) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let c = 0; c < 8; c++) {
      const a = id[c] = car.grid[((i + (c & 1)) * ny + j + ((c >> 1) & 1)) * nz + k + (c >> 2)];
      if (a < 0) continue cell;
      for (let d = 0; d < 3; d++) { lo[d] = Math.min(lo[d], X[3 * a + d]); hi[d] = Math.max(hi[d], X[3 * a + d]); }
    }
    if (p.some((v, d) => v < lo[d] || v > hi[d])) continue;
    const s = [0.5, 0.5, 0.5];
    let near = false;
    for (let it = 0; it < 12 && !near; it++) {   // Newton for the place in the cell
      const f = [-p[0], -p[1], -p[2]], J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let c = 0; c < 8; c++) {
        const w = [0, 1, 2].map(d => c >> d & 1 ? s[d] : 1 - s[d]);
        for (let d = 0; d < 3; d++) { const x = X[3 * id[c] + d]; f[d] += w[0] * w[1] * w[2] * x; for (let e = 0; e < 3; e++) J[e][d] += (c >> e & 1 ? 1 : -1) * w[(e + 1) % 3] * w[(e + 2) % 3] * x; }
      }
      const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const det = dot(J[0], cr(J[1], J[2]));
      if (Math.abs(det) < 1e-12) break;
      const q = [dot(f, cr(J[1], J[2])) / det, dot(J[0], cr(f, J[2])) / det, dot(J[0], cr(J[1], f)) / det];
      for (let d = 0; d < 3; d++) s[d] -= Math.max(-0.6, Math.min(0.6, q[d]));
      near = Math.hypot(...q) < 1e-6;
    }
    if (!near || s.some(v => v < -1e-3 || v > 1.001)) continue;
    const u = car.colX[i] + s[0] * (car.colX[i + 1] - car.colX[i]) - C.xMin, y = C.yBottom + (j + s[1]) * car.sy, z = -C.latHalfW + (k + s[2]) * car.sz;
    // the ways out of the undeformed outline, each measured in the deformed car
    // (the half width at this height: that of the side panels there)
    let half = 0;
    for (const q of C.parts) if (/Door|Fender/.test(q.name)) for (const s of q.samples) if (Math.abs(s[1] - y) < 0.06) half = Math.max(half, Math.abs(s[2]));
    half = half || C.width / 2;
    const x = u + C.xMin, floor = C.yBottom - 0.12, out = [[x, Phys.topHeight(u, C), z], [x, y, half], [x, y, -half], [C.xMin, y, z], [C.xMin + C.length, y, z], [x, floor, z]];
    if (y > out[0][1] || y < floor || Math.abs(z) > half || u < 0 || u > C.length) return -1;
    const id8 = new Int32Array(8), t = new Float64Array(3), w = [0, 0, 0];
    return Math.min(...out.map((r) => { Phys.embedPoint(car, r[0], r[1], r[2], id8, 0, t, 0, null); Phys.embeddedPos(X, id8, 0, t, 0, w); return Math.hypot(w[0] - p[0], w[1] - p[1], w[2] - p[2]); }));
  }
  return -1;
}

if (!shard && !ran) { failures++; console.log(`no scenario's name contains "${filter}"`); }
if (shard) console.log(`\n${ran} scenarios run, ${failures} with problems`);
else console.log(failures ? `\n${failures} scenario(s) with problems` : '\nall scenarios ran without NaN, energy gain, missed contact or failed destruction checks');
process.exit(failures ? 1 : 0);
