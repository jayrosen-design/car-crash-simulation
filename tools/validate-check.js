/* Compares the simulator's 56 km/h full-width rigid-barrier crash with public crash tests of the same
 * kind (tools/validation/tests.json, from NHTSA's vehicle crash test database; docs/validation.md says how).
 *   node tools/validate-check.js            (a few seconds; exits non-zero if anything below changed)
 *   node tools/validate-check.js --plot     (also redraws docs/validation-pulses.svg)
 *
 * Both sides are measured the same way: the cabin's deceleration in g, CFC 60, from first contact; its
 * speed and travel are integrated from it. The tolerance isn't chosen by hand. It comes from three pairs
 * of sister tests (the same car tested twice, in different model years): the difference that two tests
 * of one car stay within 95% of the time (Student's t for three pairs). The two distances between curves
 * (phase, scatter) have no sign to do that with: there the limit is the most different pair of the three.
 *
 * Where the model misses, HELD keeps the measured gap: the check passes while the gap stays what
 * docs/validation.md says it is, and fails when it changes, for better or worse.
 */
'use strict';
const fs = require('fs'), path = require('path');
const Veh = require('../js/vehicles.js'), Phys = require('../js/physics.js'), Guid = require('../js/guidance.js');

const TESTS = new Map(JSON.parse(fs.readFileSync(path.join(__dirname, 'validation', 'tests.json'), 'utf8')).map((t) => [t.test, t]));
const G = 9.80665, H = 2e-4, KMH = 56;   // m/s2, s between samples, the app's test speed
const CARS = { lexus: [6643, 7873], mustang: [9059], crownvic: [3614] };   // the tests each car is compared with
const PAIRS = [[6643, 7873], [6646, 7475], [5677, 6221]];
const T95 = 3.182;   // Student's t, 95% two-sided, for three pairs

// what is compared: rel = in % of the reference, otherwise in the unit given
const METRICS = [
  { key: 'crush', name: 'Crush (cabin travel to standstill)', unit: 'mm', rel: true },
  { key: 'peak', name: 'Peak deceleration', unit: 'g', rel: true },
  { key: 'mean', name: 'Average deceleration to standstill', unit: 'g', rel: true },
  { key: 'stop', name: 'Time to zero velocity', unit: 'ms', rel: true },
  { key: 'rebound', name: 'Rebound speed', unit: 'km/h' },
  { key: 'M', name: 'Shape: magnitude (Sprague-Geers)', unit: '%', shape: true },
  { key: 'P', name: 'Shape: phase (Sprague-Geers)', unit: '%', shape: true, distance: true },
  { key: 'S', name: 'Shape: scatter of the difference', unit: '% of peak', shape: true, distance: true },
];
// the gaps where the model misses, as measured (the same units as the tolerance)
const HELD = {
  lexus: { peak: 42.4, P: 20.1, S: 27.1 },
  mustang: { mean: -12.2, stop: 14.9, P: 19.2, S: 21.5 },
  crownvic: { crush: -23.0, peak: 77.0, mean: -11.4, stop: 13.4, rebound: -7.2, P: 27.3, S: 43.2 },
};
const HOLD = 0.5;   // how far a held gap may move (the solver repeats exactly)

// numbers from a pulse: a = deceleration in g every H s from first contact, kmh = impact speed
function measure(a, kmh) {
  const v0 = kmh / 3.6;
  let v = v0, x = 0, peak = 0, peakAt = 0, stop = -1, crush = 0, vMin = v0;
  for (let i = 0; i < a.length - 1; i++) {
    if (a[i] > peak) { peak = a[i]; peakAt = i * H * 1000; }
    const w = v - (a[i] + a[i + 1]) / 2 * G * H;
    x += (v + w) / 2 * H; v = w;
    if (stop < 0 && v <= 0) { stop = (i + 1) * H; crush = x; }
    vMin = Math.min(vMin, v);
  }
  return { crush: crush * 1000, peak, peakAt, mean: v0 / G / stop, stop: stop * 1000, rebound: -vMin * 3.6 };
}
// how two pulses differ in shape over the 150 ms: Sprague and Geers' magnitude and phase, and the
// standard deviation of the difference, in % (of the reference's peak)
function shape(a, ref) {
  let aa = 0, rr = 0, ar = 0, d = 0, dd = 0, peak = 0;
  const n = ref.length;
  for (let i = 0; i < n; i++) {
    aa += a[i] * a[i]; rr += ref[i] * ref[i]; ar += a[i] * ref[i];
    d += a[i] - ref[i]; dd += (a[i] - ref[i]) ** 2; peak = Math.max(peak, ref[i]);
  }
  return { M: 100 * (Math.sqrt(aa / rr) - 1), P: 100 * Math.acos(Math.min(1, ar / Math.sqrt(aa * rr))) / Math.PI, S: 100 * Math.sqrt(dd / n - (d / n) ** 2) / peak };
}
const first10 = (a) => a.slice(0, 51).reduce((s, g) => s + g, 0) / 51;   // mean deceleration over the first 10 ms
// the plainest guess for comparison: a half-sine that stops the car and throws it back as the test did
function halfSine(ref, kmh) {
  const D = Math.PI * ref.stop / Math.acos(1 - 2 * kmh / (kmh + ref.rebound)), A = (kmh + ref.rebound) / 3.6 * Math.PI / (2 * D / 1000) / G;
  return ref.decelG.map((_, i) => { const ms = i * H * 1000; return ms < D ? A * Math.sin(Math.PI * ms / D) : 0; });
}
const average = (tests, f) => tests.reduce((s, t) => s + f(t), 0) / tests.length;
function reference(numbers) {
  const tests = numbers.map((n) => TESTS.get(n)), m = tests.map((t) => measure(t.decelG, t.kmh)), out = { tests, each: m };
  for (const k of Object.keys(m[0])) out[k] = average(m, (q) => q[k]);
  out.decelG = tests[0].decelG.map((_, i) => average(tests, (t) => t.decelG[i]));
  out.massKg = average(tests, (t) => t.massKg);
  return out;
}

const pairs = PAIRS.map(([a, b]) => {
  const A = TESTS.get(a), B = TESTS.get(b), ma = measure(A.decelG, A.kmh), mb = measure(B.decelG, B.kmh), s = shape(A.decelG, B.decelG);
  return Object.fromEntries(METRICS.map((q) => [q.key, q.shape ? s[q.key] : q.rel ? 200 * (ma[q.key] - mb[q.key]) / (ma[q.key] + mb[q.key]) : ma[q.key] - mb[q.key]]));
});
const TOL = Object.fromEntries(METRICS.map((q) => [q.key, q.distance ? Math.max(...pairs.map((p) => p[q.key])) : T95 * Math.sqrt(average(pairs, (p) => p[q.key] ** 2))]));

// the simulator's crash, set up as the app does it
function crash(key, massKg) {
  const V = Veh.get(key), ax = Phys.axles(V), speed = KMH / 3.6;
  const app = Guid.createApproach({ speed, angle: 0, massKg, wheelbase: ax.wheelbase, rearToCenter: -ax.rearX, length: V.length, width: V.width });
  while (app.gap() > 0.01 + speed * 0.004) app.step(0.001);
  const sim = Phys.createImpactSim({ vehicle: V, massKg, stiffness: 'standard', barrier: 'rigid', damage: 'realistic', pose: app.pose(), speed: app.state.v, yawRate: app.state.yawRate });
  sim.advance(1e9);
  const res = sim.finalize(), p = res.pulse, every = Math.round(H / p.dt);
  const a = TESTS.get(6643).decelG.map((_, i) => -p.ax[p.i0 + i * every] / G);
  return Object.assign(measure(a, res.metrics.impactSpeed * 3.6), { decelG: a, massKg, app: res.metrics });
}

const fmt = (x, d = 1) => x.toFixed(d), sign = (x, d = 1) => (x > 0 ? '+' : '') + x.toFixed(d);
if (require.main === module) {
  console.log('Tolerances, from three pairs of sister tests (differences in % or the unit given):');
  for (const q of METRICS) console.log(`  ${q.name.padEnd(36)} pairs ${pairs.map((p) => sign(p[q.key]).padStart(6)).join(' ')}   tolerance ±${fmt(TOL[q.key])}${q.rel ? '%' : ' ' + q.unit}`);
  let problems = 0, missed = 0, total = 0;
  const drawn = [];
  for (const [key, numbers] of Object.entries(CARS)) {
    const V = Veh.get(key), ref = reference(numbers), sim = crash(key, V.massKg);
    Object.assign(sim, shape(sim.decelG, ref.decelG));
    console.log(`\n=== ${V.title}, ${V.massKg} kg, against ${ref.tests.map((t) => `test ${t.test} (${t.year} ${t.vehicle}, ${t.massKg} kg, ${t.kmh} km/h)`).join(' and ')}`);
    for (const q of METRICS) {
      const gap = q.shape ? sim[q.key] : q.rel ? 100 * (sim[q.key] / ref[q.key] - 1) : sim[q.key] - ref[q.key];
      const inside = Math.abs(gap) <= TOL[q.key], held = (HELD[key] || {})[q.key], u = q.rel ? '%' : ' ' + q.unit;
      let verdict = inside ? 'agrees' : 'MISSES';
      total++; if (!inside) missed++;
      if (held === undefined ? !inside : inside || Math.abs(gap - held) > HOLD) {
        problems++;
        verdict += held === undefined ? '  PROBLEM: a new miss' : `  PROBLEM: the gap was ${sign(held)}${u}`;
      } else if (held !== undefined) verdict += ' (known)';
      const values = q.shape ? '' : `test ${fmt(ref[q.key], q.unit === 'mm' ? 0 : 1)}, model ${fmt(sim[q.key], q.unit === 'mm' ? 0 : 1)} ${q.unit}`;
      console.log(`  ${q.name.padEnd(36)} ${values.padEnd(32)} gap ${(sign(gap) + u).padStart(16)}  (±${fmt(TOL[q.key])})  ${verdict}`);
    }
    const heavy = crash(key, ref.massKg);
    console.log(`  for information: the first 10 ms average ${fmt(first10(ref.decelG))} g in the test, ${fmt(first10(sim.decelG))} g in the model`);
    console.log(`    peak at ${fmt(ref.peakAt, 0)} ms, model ${fmt(sim.peakAt, 0)} ms; at the test's ${fmt(ref.massKg, 0)} kg the model gives crush ${fmt(heavy.crush, 0)} mm, peak ${fmt(heavy.peak)} g, stop ${fmt(heavy.stop, 0)} ms, rebound ${fmt(heavy.rebound)} km/h`);
    console.log(`    left after the crash: test ${ref.tests.map((t) => t.lengthBefore - t.lengthAfter).join(' and ')} mm shorter (centreline), model's front face ${fmt(sim.app.residualCrush * 1000, 0)} mm back (largest ${fmt(sim.app.maxCrush * 1000, 0)} mm)`);
    const h = shape(halfSine(ref, average(ref.tests, (t) => t.kmh)), ref.decelG);
    console.log(`    a half-sine fitted to the test's stop and rebound would score phase ${fmt(h.P)}%, scatter ${fmt(h.S)}% of peak`);
    drawn.push({ V, ref, sim });
  }
  console.log(`\n${total - missed} of ${total} comparisons inside the tolerance, ${missed} outside`);
  if (process.argv.includes('--plot')) plot(drawn);
  console.log(problems ? `${problems} problem(s): a comparison no longer matches docs/validation.md` : 'every comparison is as docs/validation.md says');
  process.exit(problems ? 1 : 0);
}

// docs/validation-pulses.svg: one panel per car, the tests' pulses and the model's
function plot(cars) {
  const W = 760, PH = 190, L = 48, R = 16, TOP = 64, gap = 52, x = (ms) => L + ms / 120 * (W - L - R), TEST = '#257de0', MODEL = '#e8590c';
  const out = [], text = (px, py, s, more = '') => out.push(`<text x="${px}" y="${py}" ${more}>${s}</text>`);
  const height = TOP + cars.length * (PH + gap);
  text(L, 22, 'Cabin deceleration in a 56 km/h full-width barrier crash', 'class="h"');
  out.push(`<path d="M${L} 40h22" stroke="${TEST}" stroke-width="2"/><path d="M${L + 190} 40h22" stroke="${MODEL}" stroke-width="2"/>`);
  text(L + 28, 44, 'crash tests (NHTSA)'); text(L + 218, 44, 'simulator'); text(W - R, 44, 'g, CFC 60', 'text-anchor="end"');
  cars.forEach(({ V, ref, sim }, n) => {
    const y0 = TOP + n * (PH + gap) + 18, y = (g) => y0 + (75 - g) / 100 * PH;
    text(L, y0 - 6, `${V.title}: test${ref.tests.length > 1 ? 's' : ''} ${ref.tests.map((t) => `${t.test} (${t.year})`).join(' and ')}`, 'class="p"');
    for (const g of [-25, 0, 25, 50, 75]) {
      out.push(`<path d="M${L} ${y(g).toFixed(1)}H${W - R}" stroke="${g ? '#e7e7e7' : '#9c9c9c'}"/>`);
      text(L - 6, (y(g) + 4).toFixed(1), g, 'text-anchor="end"');
    }
    for (let ms = 0; ms <= 120; ms += 20) text(x(ms), y0 + PH + 15, ms + (ms === 120 ? ' ms' : ''), `text-anchor="${ms === 120 ? 'end' : 'middle'}"`);
    const line = (a, colour, width) => out.push(`<polyline fill="none" stroke="${colour}" stroke-width="${width}" stroke-linejoin="round" points="${a.slice(0, 601).filter((_, i) => i % 5 === 0).map((g, i) => `${x(i).toFixed(1)},${y(g).toFixed(1)}`).join(' ')}"/>`);
    ref.tests.forEach((t) => line(t.decelG, TEST, 2));
    line(sim.decelG, MODEL, 2);
  });
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'validation-pulses.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${height}" role="img" aria-label="Cabin deceleration over time, crash tests against the simulator, for three cars">
<style>text{font:12px system-ui,sans-serif;fill:#666}.h{font-size:16px;font-weight:600;fill:#191919}.p{font-size:13px;font-weight:600;fill:#191919}</style>
<rect width="${W}" height="${height}" fill="#fff"/>
${out.join('\n')}
</svg>
`);
}
