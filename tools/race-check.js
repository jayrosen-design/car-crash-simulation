/* Checks for the Race game's DOM-free parts, in Node:
 *   node tools/race-check.js            all checks
 *   node tools/race-check.js race       only checks whose name contains "race"
 *
 * level:   the circuit's length and smallest radius are in range, no collider reaches into the
 *          road, the same seed gives the same city
 * car:     the car-select screen's figures (RaceCar.measure): 0-100 km/h, top speed, braking from
 *          100 and cornering grip in plausible bands, boost faster, for the Lexus and Mustang; a crash
 *          is detected head-on into a wall and not in a shallow scrape
 * car-<key>: the garage's own cars (js/garage.js) against their design: top speed within 4%, 0-100
 *          km/h within 10% and cornering within 0.04 g where the design gives them, boost faster
 * nearmiss: passing traffic within 1.2 m counts (0.8 and 1.1 m), 1.5 m doesn't, oncoming is told apart
 * props:   each kind, driven into: knocked over (or away), no crash, the car only a little slower,
 *          settled again
 * stack:   props as boxes: a street light toppled onto a parked car comes to rest across it (touching,
 *          no deeper than 2 cm, its box clear of the ground at the car's end) and falls once the car
 *          drives off; three crates dropped on each other stand, and the top ones fall when the bottom
 *          one is knocked away; one of a level's own stacks doesn't move by itself when it's woken
 * jump:    airtime off the first ramp (fast and slow) and over a hill's crest (stays down at
 *          108 km/h, takes off at 216)
 * kerb:    crossing the kerb at 40 km/h lifts the body 1-8 cm and it settles again within 1.5 s, with a
 *          strike for the game; harder hits strike harder, driving in the lane never does, and the
 *          car's path is the same to the bit as over flat ground
 * progress: laps and race order (ai.js): crossing the line counts a lap once, reversing over it
 *          doesn't, and a car put back on the road keeps its place
 * damage:  the health bar's rule: a scrape is free, a nudge cheap, a 47 km/h wall a fifth, 100 km/h
 *          a wreck
 * race:    eight AI cars race three laps through the traffic; all must finish, none stuck for more
 *          than 5 s, the winner's time near the 3 minutes the race is laid out for; the lane-bound
 *          traffic never overlaps
 * wall-angle: nose first into a wall at 18 m/s along its normal is a crash; the same 18 m/s with the
 *          car 60 degrees off square (sliding in) is not, and costs the player less health
 * wall-slide: a car pushed broadside into a wall touches it at the middle of its side (not at a
 *          corner, one or the other from step to step); a 26 degree scrape at 108 km/h keeps most of
 *          its speed (the walls are slippery: 84% kept with the old friction) and leaves the car
 *          running along the wall, not spun round
 * slam:    real contacts classified (rules.js): the player's shunt from behind, side slams, a rub, and
 *          a rival's slam on the player
 * takedown-rules: the rules' timeline: a fragile slammed rival wrecks on a light touch, the takedown
 *          counts half a second later, a second one soon after is a double, a crash before it counts
 *          loses it, a slammed rival that touches something and comes through is denied (and not
 *          without a touch), a tailgated rival's wreck is a psyche-out, three in 30 s a spree; a
 *          player crashing within the window of a rival's slam was taken down by it, and taking it
 *          down then is a revenge takedown; a player who touches something after a rival's full
 *          slam and comes through had a lucky escape
 * attack:  an aggressive rival (ai.js) 15 m behind the player's car in the next lane catches it and
 *          drives into it within 8 s; a calm one never does
 * score:   score.js on its own: near misses chain (and are lost in a crash), the runs pay nothing
 *          before their minimum and then the metres before too, boost likewise, and bank when they
 *          end; takedown points add up; the breakdown sums to the score
 * drift:   the player's handling (vehicle.js, car.arcade) at 90 km/h: a brake tap with full lock,
 *          then throttle steering in, holds a 20-45 degree slide for at least 1.5 s keeping over 80%
 *          of the speed, and straightens up within 1.5 s of letting go (both cars); the same
 *          inputs don't make a rival's car drift
 * reverse: the player's car holding the brake from a standstill backs up to 30 km/h within 2 s and
 *          no faster than 60 km/h (both cars); a rival's car still takes over 2 s
 * shove:   steering into a car alongside pushes it away harder than holding the wheel straight, and
 *          faster than the contacts alone would (6.3 m/s sideways at most without world.js's shove)
 * rig-ducati: the motorcycle: 0-100 km/h in 3.0-3.6 s, top 221-239 km/h, leaning by atan(ay/g) in a
 *          steady turn, a wheelie that comes and settles, nothing NaN after a hard slalom or on the street
 * rig-osprey: the drone hovers at 0.60 m (within 2 cm), follows the hills (within 0.1 m), never counts
 *          as airborne over the ramps, slides more than the Lexus, top 135-145 km/h
 * rig-hop: the drone hopping clears a stopped Lexus and a 1.1 m barrier, still hits a post, and
 *          can't hop again within its cooldown
 * rig-type87: the armoured car's top 96-104 km/h, a 90 degree turn on the spot in 1.5-4 s, a stopped
 *          Lexus shoved over 3 m with over 70% of its speed kept, and its reach after a respec
 * rig-armour: the armoured car takes no damage from cars and a quarter from walls
 * rig-crash: the motorcycle at 100 km/h into a parked car: the rider and parts come off, it stays
 *          above the ground, the same twice, worked out in under 40 ms (best of twenty runs); at 230
 *          km/h it isn't slowed by a speed cap; the drone loses all six arms
 * rig-rider: the motorcycle's rider, a jointed body, at 60, 100, 150 and 230 km/h off the bike down an
 *          open road, into a car's side, a wall and a glancing wall: no energy gained (within 0.1%), the
 *          joints together (within 25 mm) and at most 15 degrees past their stops for an instant, never
 *          over 8 cm into the ground, the limbs flung by the hit, at rest within the slide's time (v / 0.6 g) and 3 s;
 *          and as drawn in the same crashes of the motorcycle: every joint inside its limits in every
 *          frame, knees and elbows bending over 30 degrees and only the one way, nothing over 3 cm under
 *          the ground, the same twice to the bit
 * slope:   the crash solver on the games' hills: the Lexus into a wall at 60 and 100 km/h on the
 *          steepest crest and the steepest slope of the race tracks and on Destruction's Main St ends
 *          up on the surface (its lowest point within 5 cm, the parts that came off above it) without
 *          gaining energy; where the ground is level, the crash is the same to the bit as without it
 * Exits non-zero on any failure.
 */
'use strict';
const path = require('path');
global.CAR_PHYS = {};
require(path.join(__dirname, '../models/lexus.phys.js'));
require(path.join(__dirname, '../models/mustang.phys.js'));
const Veh = require(path.join(__dirname, '../js/vehicles.js'));
const Garage = require(path.join(__dirname, '../js/garage.js'));
global.CrashLevel = require(path.join(__dirname, '../js/race/level.js'));
global.RaceCar = require(path.join(__dirname, '../js/race/vehicle.js'));
const RaceWorld = require(path.join(__dirname, '../js/race/world.js'));
const RaceAI = require(path.join(__dirname, '../js/race/ai.js'));
const RaceProps = require(path.join(__dirname, '../js/race/props.js'));
const RaceRules = require(path.join(__dirname, '../js/race/rules.js'));
const RaceScore = require(path.join(__dirname, '../js/race/score.js'));
const RaceRigs = require(path.join(__dirname, '../js/race/rigs.js'));
const Wrecks = require(path.join(__dirname, '../js/destruction/wrecks.js'));
const Junction = require(path.join(__dirname, '../js/destruction/junction.js'));
const Phys = require(path.join(__dirname, '../js/physics.js'));
const RaceCrash = require(path.join(__dirname, '../js/race/crash.js'));
const filter = process.argv[2];
let failures = 0;
const check = (name, ok, detail) => { console.log(`=== ${name}: ${detail} ${ok ? 'OK' : 'PROBLEM'}`); if (!ok) failures++; };
const want = (name) => !filter || name.includes(filter);

const level = CrashLevel.build();
// the level checks for each track (the downtown circuit: 'level'; the others 'level-<key>')
function checkLevel(level, name, lapMax) {
  const C = level.circuit;
  let kmax = 0; for (let i = 0; i < C.N; i++) kmax = Math.max(kmax, Math.abs(C.k[i]));
  let inRoad = 0;
  for (const q of level.colliders.cyls) { const f = level.nearest(q.x, q.z), p = level.poseAt(f.s, 0); if (Math.hypot(q.x - p.x, q.z - p.z) < level.roadHalf) inRoad++; }
  for (const b of level.colliders.boxes) {
    const c = Math.cos(b.angle), s = Math.sin(b.angle);
    for (const [u, w] of [[1, 1], [1, -1], [-1, 1], [-1, -1], [0, 0]]) {
      const x = b.x + c * u * b.hx - s * w * b.hz, z = b.z + s * u * b.hx + c * w * b.hz, f = level.nearest(x, z), p = level.poseAt(f.s, 0);
      if (Math.hypot(x - p.x, z - p.z) < level.roadHalf) inRoad++;
    }
  }
  const again = CrashLevel.build({ level: level.level });
  const same = JSON.stringify(again.buildings) === JSON.stringify(level.buildings) && JSON.stringify(again.colliders) === JSON.stringify(level.colliders);
  check(name, level.length > 1400 && level.length < lapMax && 1 / kmax >= 25 && inRoad === 0 && same,
    `lap ${level.length.toFixed(0)} m (1400-${lapMax}), tightest corner ${(1 / kmax).toFixed(0)} m radius (at least 25), ${level.buildings.length} buildings, ${inRoad} colliders in the road (must be 0), same seed same city: ${same}`);
}
for (const key of Object.keys(CrashLevel.LEVELS)) {
  const name = key === 'downtown' ? 'level' : 'level-' + key;
  if (want(name)) checkLevel(key === 'downtown' ? level : CrashLevel.build({ level: key }), name, key === 'downtown' ? 1800 : 2000);
}

if (want('car')) {
  for (const key of ['lexus', 'mustang']) {
    // the figures the car-select screen shows
    const { t100, top, topBoost, stop100: stop, lateralG } = RaceCar.measure(Veh.get(key));
    check(`car-${key}`, t100 > 3.5 && t100 < 8 && top > 190 && top < 260 && topBoost > top && stop > 30 && stop < 45 && lateralG > 0.8 && lateralG < 1.3,
      `0-100 km/h ${t100.toFixed(1)} s (3.5-8), top ${top.toFixed(0)} km/h (190-260), ${topBoost.toFixed(0)} with boost (faster), 100-0 in ${stop.toFixed(1)} m (30-45), cornering ${lateralG.toFixed(2)} g (0.8-1.3)`);
  }
  for (const v of Garage.LIST.filter((g) => g.type === 'car' && g.targets)) {
    const { t100, top, topBoost, lateralG } = RaceCar.measure(Veh.get(v.key)), T = v.targets;
    const ok = Math.abs(top / T.top - 1) <= 0.04 && (!T.t100 || Math.abs(t100 / T.t100 - 1) <= 0.1) && (!T.lateralG || Math.abs(lateralG - T.lateralG) <= 0.04) && topBoost > top;
    check(`car-${v.key}`, ok, `top ${top.toFixed(0)} km/h (${T.top} ±4%), 0-100 km/h ${t100.toFixed(1)} s${T.t100 ? ` (${T.t100} ±10%)` : ''}, cornering ${lateralG.toFixed(2)} g${T.lateralG ? ` (${T.lateralG} ±0.04)` : ''}, ${topBoost.toFixed(0)} km/h with boost (faster)`);
  }
  // crash detection: square into a wall at 120 km/h crashes, a 10 degree scrape at 200 km/h doesn't
  const W1 = RaceWorld.create(level), c1 = RaceCar.create(Veh.get('lexus')), b0 = level.buildings.find(b => b.front === 1), f0 = level.nearest(b0.x, b0.z), p0 = level.poseAt(f0.s, 0);
  c1.place(p0.x, p0.z, Math.atan2(b0.z - p0.z, b0.x - p0.x), 120 / 3.6); W1.add(c1);
  let hit = false; for (let i = 0; i < 240 * 3 && !hit; i++) for (const e of W1.step(1 / 240, () => ({ throttle: 0.3 }))) if (e.crash) hit = true;
  // a plain wall with nothing along it: a 400 m box beside the car's path
  const wallLevel = { collidersNear: () => [{ box: true, x: 200, z: 4, hx: 200, hz: 1, angle: 0, height: 10 }] };
  const W2 = RaceWorld.create(wallLevel), c2 = RaceCar.create(Veh.get('lexus'));
  c2.place(0, 0, 0.17, 200 / 3.6); W2.add(c2);
  let scrape = false, contacts = 0; for (let i = 0; i < 240 * 3; i++) for (const e of W2.step(1 / 240, () => ({ throttle: 1 }))) { contacts++; if (e.crash) scrape = true; }
  check('car-crash-detect', hit && !scrape && contacts > 0, `square into a building at 120 km/h: ${hit ? 'crash' : 'no crash'} (must crash); 10 degree scrape at 200 km/h: ${contacts} contacts, ${scrape ? 'crash' : 'no crash'} (must not)`);
}

if (want('nearmiss')) {
  // the player passes a lane-bound traffic car with a given side gap; once with the traffic going the
  // same way, once oncoming
  const pass = (gap, dir) => {
    const me = RaceCar.create(Veh.get('lexus')), o = RaceCar.create(Veh.get('mustang'));
    const side = me.spec.width / 2 + o.spec.width / 2 + gap;
    me.place(-40, 0, 0, 30); o.place(0, side, dir > 0 ? 0 : Math.PI, 12);
    const t = { body: { kinematic: true, car: o }, dir, nm: null };
    let got = null;
    for (let i = 0; i < 240 * 4; i++) {
      me.step(1 / 240, { throttle: 0.4 });
      o.setKinematic(o.pose.x + Math.cos(o.h) * 12 / 240, o.pose.z + Math.sin(o.h) * 12 / 240, o.h, 12, 0);
      if (i % 4 === 0) { const k = RaceAI.nearMiss(me, t); if (k) got = k; }
    }
    return got;
  };
  const a = pass(0.8, 1), a2 = pass(1.1, 1), b = pass(1.5, 1), c = pass(0.6, -1), d = pass(0.03, 1);
  check('nearmiss', a === 'near' && a2 === 'near' && b === null && c === 'oncoming' && d === null,
    `0.8 m alongside: ${a} and 1.1 m: ${a2} (must count); 1.5 m: ${b} (must not); 0.6 m past an oncoming car: ${c} (must count as oncoming); 3 cm (a touch): ${d} (must not)`);
}

if (want('props')) {
  // each kind of prop alone in a lane on the first straight, driven into: knocked over (or away),
  // no crash, the car only a little slower, and the prop settles again
  const results = [];
  let ok = true;
  for (const [type, kmh] of [['lamp', 100], ['signal', 90], ['tree', 100], ['cone', 100], ['bin', 80], ['newsbox', 80], ['hydrant', 80], ['bench', 60], ['crate', 80], ['barrel', 80]]) {
    const at = level.poseAt(380, 1.75), L2 = Object.assign({}, level, { props: [{ type, x: at.x, z: at.z, h: at.h + Math.PI / 2, y: 0 }] });
    const W = RaceWorld.create(level), P = RaceProps.create(L2), pr = P.list[0], car = RaceCar.create(Veh.get('lexus')), st = level.poseAt(350, 1.75);
    car.place(st.x, st.z, st.h, kmh / 3.6); W.add(car);
    let hit = null, crashes = 0, settled = -1;
    const x0 = pr.p[0], z0 = pr.p[2];
    for (let i = 0; i < 240 * 12; i++) {
      crashes += W.step(1 / 240, () => ({ brake: i > 240 * 2 ? 1 : 0 })).filter(e => e.crash).length;
      for (const h of P.step(1 / 240, W.bodies)) if (!hit) hit = h;
      if (hit && !pr.awake && settled < 0) settled = i / 240;
    }
    const [qx, , qz] = pr.q, tilt = Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (qx * qx + qz * qz)))) * 180 / Math.PI;
    const moved = Math.hypot(pr.p[0] - x0, pr.p[2] - z0), lost = hit ? hit.dv * 3.6 : 0;
    const good = hit && crashes === 0 && lost < 8 && moved > 3 && settled > 0 && (!pr.T.pole || tilt > 45);
    if (!good) ok = false;
    results.push(`${type} ${moved.toFixed(0)} m${pr.T.pole ? ` ${tilt.toFixed(0)}°` : ''}, -${lost.toFixed(1)} km/h, still at ${settled > 0 ? settled.toFixed(1) + ' s' : 'never'}${crashes ? ', CRASH' : ''}`);
  }
  check('props', ok, `${results.join('; ')} (each: knocked > 3 m, poles over 45°, the car < 8 km/h slower, no crash, settled within 12 s)`);
}

if (want('stack')) {
  const flat = { groundAt: (x, z, o) => Object.assign(o || {}, { h: 0, gx: 0, gz: 0 }), terrain: () => 0, collidersNear: () => [] };
  const S = Veh.get('lexus'), upright = (p) => 1 - 2 * (p.q[0] ** 2 + p.q[2] ** 2);
  const out = []; let ok = true;
  const say = (good, text) => { if (!good) ok = false; out.push(text + (good ? '' : ' (!)')); };
  for (const h of [Math.PI / 2, 0.9]) {
    const car = RaceCar.create(S), b = { car, reach: 4 }, P = RaceProps.create(Object.assign({ props: [{ type: 'lamp', x: 0, z: 0, h: 0, y: 0 }] }, flat)), pr = P.list[0];
    car.place(4.6, 1.2, h, 0);
    Object.assign(pr, { awake: true, hit: 1, w: [0, 0, -2] });   // (as if a car had just broken it off)
    for (let i = 0; i < 240 * 8; i++) P.step(1 / 240, [b]);
    // against the car's roof and bonnet as boxes: how deep the two overlap, and whether they touch
    const B = RaceProps.box(pr.p, pr.q, pr.h), G = RaceProps.box(pr.p, pr.q, pr.h.map(v => v + 0.02)), boxes = P.solidsOf(b);
    const deep = Math.max(0, ...boxes.map(o => { const c = RaceProps.boxBox(o, B); return c ? Math.max(...c.pts.map(x => x[3])) : 0; })), touching = boxes.some(o => RaceProps.boxBox(o, G)), y = pr.p[1];
    const lies = !pr.awake && touching && deep < 0.02 && y > 0.5 && Math.abs(upright(pr)) < 0.5;
    for (let i = 0; i < 240 * 5; i++) { car.vx = Math.cos(h) * 5; car.vz = Math.sin(h) * 5; car.x += car.vx / 240; car.z += car.vz / 240; P.step(1 / 240, [b]); }
    say(lies && pr.p[1] < 0.3, `a street light on a parked car: ${lies ? 'lies' : 'does not lie'} across it, ${y.toFixed(2)} m up, ${(deep * 100).toFixed(1)} cm deep; ${pr.p[1].toFixed(2)} m up once the car has gone`);
  }
  const tower = RaceProps.create(Object.assign({ props: [0, 1, 2].map(i => ({ type: 'crate', x: 0, z: 0, h: 0.2 * i, y: 0.9 * i + 0.05 })) }, flat)), T = tower.list;
  for (const p of T) p.awake = true;
  for (let i = 0; i < 240 * 4; i++) tower.step(1 / 240, []);
  const hs = T.map(p => p.p[1]), stands = T.every((p, i) => !p.awake && Math.abs(p.p[1] - (0.4 + 0.8 * i)) < 0.03);
  const ram = RaceCar.create(S); ram.place(-6, 0, 0, 12);
  for (let i = 0; i < 240 * 8; i++) { ram.x += ram.vx / 240; ram.z += ram.vz / 240; tower.step(1 / 240, [{ car: ram, reach: 4 }]); }
  say(stands && T.every(p => p.p[1] < 0.75 && !p.awake), `three crates stand ${hs.map(v => v.toFixed(2)).join(', ')} m up; driven into, they end ${T.map(p => p.p[1].toFixed(2)).join(', ')} m up`);
  // the level's own stacks: a crate on two others
  const own = RaceProps.create(level), top = own.list.find(p => p.type === 'crate' && p.p[1] - level.groundAt(p.p[0], p.p[2]).h > 1), was = top && top.p.slice();
  if (top) { top.awake = true; for (let i = 0; i < 240 * 3; i++) own.step(1 / 240, []); }
  const moved = top ? Math.hypot(...top.p.map((v, i) => v - was[i])) : Infinity;
  say(moved < 0.05 && !top.awake, `the level's crate on two others moves ${(moved * 100).toFixed(1)} cm when woken`);
  check('stack', ok, out.join('; '));
}

if (want('jump')) {
  // the first ramp and the steepest hill's crest: airtime (s) driving straight at a given speed
  const air = (s0, kmh, secs) => {
    const W = RaceWorld.create(level), car = RaceCar.create(Veh.get('lexus')), p = level.poseAt(s0, 1.75);
    car.place(p.x, p.z, p.h, kmh / 3.6); W.add(car);
    let t = 0, lands = 0;
    for (let i = 0; i < 240 * secs; i++) { lands += W.step(1 / 240, () => ({ throttle: 1, boost: kmh > 180 })).filter(e => e.kind === 'land').length; if (car.air) t += 1 / 240; }
    return { t, lands };
  };
  const fast = air(180, 144, 3), slow = air(195, 43, 4), r0 = level.ramps[0];
  const hillS = (() => { let best = 0, bs = 0; for (let s = 520; s < 680; s++) { const p = level.poseAt(s, 0), h = level.terrain(p.x, p.z); if (h > best) { best = h; bs = s; } } return bs; })();
  const crest = air(522, 108, 2.5), crestFast = air(522, 216, 1.5);
  check('jump', fast.t > 0.8 && fast.t < 1.6 && fast.lands >= 1 && slow.t < fast.t && crest.t < 0.05 && crestFast.t > 0.2,
    `ramp at s ${r0.s} (${r0.height} m): ${fast.t.toFixed(2)} s in the air from 144 km/h (0.8-1.6, lands), ${slow.t.toFixed(2)} s from 43 km/h (less); hill crest at s ${hillS}: ${crest.t.toFixed(2)} s from 108 km/h (stays down), ${crestFast.t.toFixed(2)} s from 216 km/h (takes off)`);
}

if (want('damage')) {
  // the player's damage from real hits (RaceWorld.hitDamage, at the first touch): square into a wall
  // at 13 m/s and 28 m/s, and an 8 m/s nudge from behind into another car
  const wall = { collidersNear: () => [{ box: true, x: 40, z: 0, hx: 1, hz: 30, angle: 0, height: 10 }] };
  const wallHit = (v) => {
    const W = RaceWorld.create(wall), car = RaceCar.create(Veh.get('lexus'));
    car.place(20, 0, 0, v); W.add(car);
    for (let i = 0; i < 240 * 3; i++) for (const e of W.step(1 / 240, () => ({}))) if (e.kind === 'wall') return RaceWorld.hitDamage(e, W.bodies[0]);
    return 0;
  };
  const nudge = (() => {
    const W = RaceWorld.create({ collidersNear: () => [] }), a = RaceCar.create(Veh.get('lexus')), b = RaceCar.create(Veh.get('mustang'));
    a.place(0, 0, 0, 20); b.place(7, 0, 0, 12); W.add(a); W.add(b);
    for (let i = 0; i < 240 * 3; i++) for (const e of W.step(1 / 240, () => ({}))) if (e.kind === 'car') return RaceWorld.hitDamage(e, W.bodies[0]);
    return 0;
  })();
  const d13 = wallHit(13), d28 = wallHit(28), d2 = RaceWorld.damage(2);
  check('damage', d2 === 0 && nudge < 0.03 && d13 > 0.12 && d13 < 0.35 && d28 >= 1,
    `a 2 m/s scrape ${(d2 * 100).toFixed(0)}% (none), an 8 m/s nudge into a car ${(nudge * 100).toFixed(1)}% (under 3%), a wall at 13 m/s ${(d13 * 100).toFixed(0)}% (12-35%), at 28 m/s ${(d28 * 100).toFixed(0)}% (a wreck: 100% or more)`);
}

// a full AI race on each track (downtown: 'race', about 3 minutes; the longer ones 'race-<key>')
function checkRace(level, name, tMax) {
  // eight AI cars on the grid, traffic around the leader, the props in the street; 3 laps
  const world = RaceWorld.create(level), specs = { lexus: Veh.get('lexus'), mustang: Veh.get('mustang') };
  const props = RaceProps.create(level);
  let propHits = 0, maxAwake = 0;
  const grid = [];
  for (let i = 0; i < 8; i++) { const s = level.start.s - 6 - Math.floor(i / 2) * 9, lane = i % 2 ? 5.25 : 1.75, p = level.poseAt(s, lane); grid.push({ key: i % 3 ? 'lexus' : 'mustang', x: p.x, z: p.z, h: p.h, s, lane, skill: 0.94 + i * 0.008, paint: 0, name: 'AI ' + i }); }
  const ai = RaceAI.createRivals(level, world, { grid, specs, seed: 3 });
  const traffic = RaceAI.createTraffic(level, world, { specs, seed: 5, clearStart: true });
  const STEP = 1 / 240;
  let t = 0, maxStuck = 0, overlaps = 0, crashes = 0, maxTraffic = 0;
  const lead = () => ai.rivals.reduce((m, r) => Math.max(m, (r.prog.lap - 1) * level.length + r.prog.dist), 0);
  const ctx = { traffic, racing: true, player: null, lead: () => 0 };
  while (t < 420 && ai.rivals.some(r => !r.prog.done)) {
    const leader = ai.rivals.reduce((a, b) => ((a.prog.lap - 1) * level.length + a.prog.dist) > ((b.prog.lap - 1) * level.length + b.prog.dist) ? a : b);
    if (Math.round(t * 240) % 4 === 0) traffic.step(STEP * 4, leader.body.track ? leader.body.track.s : level.start.s, ai.rivals.map(r => r.body));
    const ev = world.step(STEP, (b) => b.rival ? ai.drive(b.rival, STEP, ctx) : (b.traffic && !b.kinematic ? { brake: 0.5 } : null));
    for (const e of ev) if (e.crash) { crashes++; for (const b of [e.a, e.b]) if (b && b.rival) { b.rival.wreck = 2.5; } }
    propHits += props.step(STEP, world.bodies).filter(h => h.first).length;
    if (Math.round(t * 240) % 240 === 0) maxAwake = Math.max(maxAwake, props.awake);
    t += STEP;
    for (const r of ai.rivals) {
      ai.track(r, t, level.laps);
      if (r.wreck > 0) { r.wreck -= STEP; if (r.wreck <= 0) ai.respawn(r, r.body.track ? r.body.track.s : level.start.s); }
      if (r.stuck > 3 && !r.prog.done) ai.respawn(r, r.body.track ? r.body.track.s : level.start.s);
      if (!r.prog.done) maxStuck = Math.max(maxStuck, r.stuck);
    }
    maxTraffic = Math.max(maxTraffic, traffic.cars.length);
    if (Math.round(t * 240) % 60 === 0) {
      const tk = traffic.cars.filter(c => c.body.kinematic);
      for (let i = 0; i < tk.length; i++) for (let j = i + 1; j < tk.length; j++) if (tk[i].lane === tk[j].lane && Math.abs(level.wrapDiff(tk[i].s, tk[j].s)) < 4.2) overlaps++;
    }
  }
  const done = ai.rivals.filter(r => r.prog.done), times = done.map(r => r.prog.time).sort((a, b) => a - b);
  check(name, done.length === 8 && maxStuck < 5 && overlaps === 0 && times[0] > 150 && times[0] < tMax,
    `${done.length}/8 finished 3 laps; winner ${times.length ? times[0].toFixed(0) : '-'} s, last ${times.length ? times[times.length - 1].toFixed(0) : '-'} s (winner 150-${tMax} s${tMax === 210 ? ': about 3 minutes' : ''}); longest stuck ${maxStuck.toFixed(1)} s (under 5); ${crashes} crashes; ${propHits} props knocked over (up to ${maxAwake} moving at once); traffic up to ${maxTraffic} cars, ${overlaps} lane overlaps (must be 0)`);
}
for (const key of Object.keys(CrashLevel.LEVELS)) {
  const name = key === 'downtown' ? 'race' : 'race-' + key;
  if (want(name)) checkRace(key === 'downtown' ? level : CrashLevel.build({ level: key }), name, key === 'downtown' ? 210 : 280);
}

if (want('kerb')) {
  const drive = (kmh, deg, kerbed, secs = 3) => {   // from the middle of the road, turned toward the kerb, no steering
    const w = RaceWorld.create(Object.assign({}, level, { collidersNear: () => [] }, kerbed ? {} : { kerbDist: null })), car = RaceCar.create(Veh.get('lexus'));
    const me = w.add(car, { kind: 'player' }), p = level.poseAt(level.start.s, 4);
    car.place(p.x, p.z, p.h + deg * Math.PI / 180, kmh / 3.6);
    const o = { peak: 0, low: 0, hit: 0, hits: 0, last: 0, path: [] };
    for (let i = 0; i < 240 * secs; i++) {
      w.step(1 / 240, () => ({}));
      o.peak = Math.max(o.peak, car.kerbY); o.low = Math.min(o.low, car.kerbY);
      if (car.kerbHit > 0.3) { o.hit = Math.max(o.hit, car.kerbHit); o.hits++; }
      car.kerbHit = 0;
      if (Math.abs(car.kerbY) > 0.002) o.last = i / 240; else if (!o.hits) o.from = i / 240;
      o.path.push(car.x, car.z, car.h, car.vx, car.vz, car.y);
    }
    return o;
  };
  const a = drive(40, 25, true), flat = drive(40, 25, false), fast = drive(80, 25, true), lane = drive(40, 0, true, 2);
  const same = a.path.every((v, i) => v === flat.path[i]);
  check('kerb', a.peak > 0.01 && a.peak < 0.08 && a.hits >= 2 && a.last - a.from < 1.5 && fast.hit > 1.5 * a.hit && lane.hits === 0 && lane.peak === 0 && same,
    `40 km/h, 25 deg: body up ${(a.peak * 100).toFixed(1)} cm (1-8), down ${(-a.low * 100).toFixed(1)}, ${a.hits} strikes, up to ${a.hit.toFixed(1)} m/s, settled ${(a.last - a.from).toFixed(2)} s after it began; 80 km/h: ${fast.hit.toFixed(1)} m/s; in the lane ${lane.hits} strikes; path ${same ? 'the same' : 'CHANGED'}`);
}
if (want('progress')) {
  // laps and positions: a car walked round the loop a metre at a time from the grid, put back on the
  // road now and then (a crash's respawn), as the game and ai.js keep track of it
  const L = level.length, S = level.start.s, at = (s) => ((s % L) + L) % L;
  const walk = (moves) => {   // moves: { [metre]: metres it's put down ahead (+) or behind (-) }
    const pr = RaceAI.progressAt(level, at(S - 30)), laps = [];
    let d = -30;
    for (let i = 0; d < 2 * L + 40 && i < 1e5; i++) {
      const m = moves[i]; if (m) { d += m; RaceAI.moveTo(level, pr, at(S + d)); } else d += 1;
      if (RaceAI.advance(level, pr, at(S + d))) { laps.push(Math.round(d)); pr.lap++; }
    }
    return { laps, off: Math.abs((pr.lap - 1) * L + pr.dist - d) };
  };
  const n = Math.round(L), plain = walk({}), over = walk({ [n + 24]: 12 }), back = walk({ [n + 34]: -20 }), ahead = walk({ [n + 5]: 60 });
  const two = (w) => w.laps.length === 2 && w.off < 1;
  const g = RaceAI.progressAt(level, at(S - 8)), h = RaceAI.progressAt(level, at(S - 26));
  check('progress', two(plain) && two(over) && two(back) && two(ahead) && Math.abs(g.dist - h.dist - 18) < 0.01,
    `two laps counted in two (${plain.laps.length}), also when put down over the line 12 m on (${over.laps.length}) or 60 m on (${ahead.laps.length}), and only once when put back behind it (${back.laps.length}); distance kept to ${Math.max(plain.off, over.off, back.off, ahead.off).toFixed(2)} m (under 1); the grid's rows ${(g.dist - h.dist).toFixed(0)} m apart in the order (18)`);
}

if (want('wall-angle')) {
  // a plain wall (its face along x at z = 3), the car coming at it 18 m/s along the wall's normal:
  // nose first, or 60 degrees off square at twice the speed
  const wall = { collidersNear: () => [{ box: true, x: 0, z: 4, hx: 300, hz: 1, angle: 0, height: 10 }] };
  const first = (h, v) => {
    const W = RaceWorld.create(wall), c = RaceCar.create(Veh.get('lexus'));
    c.place(0, -3, h, v); W.add(c);
    for (let i = 0; i < 240 * 2; i++) for (const e of W.step(1 / 240, () => ({}))) if (e.kind === 'wall') return { crash: e.crash, vn: e.vn, sq: e.sq || 0, dmg: RaceWorld.hitDamage(e, W.bodies[0]) };
    return { crash: null, vn: 0, sq: 0, dmg: 0 };
  };
  const square = first(Math.PI / 2, 18), slide = first(Math.PI / 6, 36);
  check('wall-angle', square.crash === true && slide.crash === false && slide.dmg < square.dmg && Math.abs(slide.vn - square.vn) < 2,
    `nose first at ${square.vn.toFixed(1)} m/s (square ${square.sq.toFixed(2)}): ${square.crash ? 'crash' : 'no crash'} (must crash), health ${(square.dmg * 100).toFixed(0)}%; ` +
    `60 degrees off at ${slide.vn.toFixed(1)} m/s (square ${slide.sq.toFixed(2)}): ${slide.crash ? 'crash' : 'no crash'} (must not), health ${(slide.dmg * 100).toFixed(0)}% (less)`);
}

if (want('wall-slide')) {
  const wall = { collidersNear: () => [{ box: true, x: 0, z: 4, hx: 300, hz: 1, angle: 0, height: 10 }] };
  // broadside: heading along the wall, moving sideways into it at 5 m/s
  const W1 = RaceWorld.create(wall), c1 = RaceCar.create(Veh.get('lexus'));
  c1.place(0, 1.5, 0, 0); c1.vz = 5; W1.add(c1);
  let off = null;
  for (let i = 0; i < 240 && off === null; i++) for (const e of W1.step(1 / 240, () => ({}))) if (e.kind === 'wall') { const B = W1.box(W1.bodies[0]); off = Math.abs((e.x - B.x) * B.ux + (e.z - B.z) * B.uz); }
  // a scrape: 26 degrees into the wall at 30 m/s, on the throttle
  const W2 = RaceWorld.create(wall), c2 = RaceCar.create(Veh.get('lexus'));
  c2.place(0, 0, 0.45, 30); W2.add(c2);
  let touches = 0;
  for (let i = 0; i < 240 * 2; i++) for (const e of W2.step(1 / 240, () => ({ throttle: 0.5 }))) if (e.kind === 'wall') touches++;
  const kept = c2.speed / 30;
  check('wall-slide', off !== null && off < 0.3 && touches > 0 && kept > 0.88 && Math.abs(c2.h) < 0.3,
    `broadside contact ${off === null ? '-' : off.toFixed(2)} m from the middle of the side (under 0.3); scrape: ${touches} contacts, ${(kept * 100).toFixed(0)}% of the speed kept after 2 s (over 88%), heading ${c2.h.toFixed(2)} rad off the wall (under 0.3)`);
}

if (want('slam')) {
  // the player (a) and a rival (b) on an open road; the first slam of the player on the rival
  const run = (pa, pb, rivalSteer = 0) => {
    const W = RaceWorld.create({ collidersNear: () => [] }), A = RaceCar.create(Veh.get('lexus')), B = RaceCar.create(Veh.get('mustang'));
    A.place(...pa); B.place(...pb);
    const a = W.add(A, { kind: 'player' }), b = W.add(B, { kind: 'rival' }), R = RaceRules.create(), r = { body: b };
    let touches = 0;
    for (let i = 0; i < 240 * 2; i++) for (const e of W.step(1 / 240, (x) => x === a ? { throttle: 0.3 } : { throttle: 0.3, steer: rivalSteer })) {
      if (e.kind !== 'car') continue;
      touches++;
      const s = R.contact(e, a, r, i / 240);
      if (s) return `${s.by} ${s.type} ${s.full ? 'full' : 'light'}`;
    }
    return touches ? 'rub' : 'no contact';
  };
  const got = {
    rearFull: run([0, 0, 0, 30], [8, 0, 0, 20]),            // 10 m/s faster, into its tail
    rearLight: run([0, 0, 0, 25], [8, 0, 0, 20]),           // 5 m/s faster
    sideFull: run([0, 0, 0.25, 25], [0, 2.6, 0, 25]),       // turned into it: about 6 m/s sideways
    sideLight: run([0, 0, 0.12, 25], [0, 2.6, 0, 25]),      // about 3 m/s
    rub: run([0, 0, 0.04, 25], [0, 2.6, 0, 25]),            // about 1 m/s
    rivals: run([0, 0, 0, 25], [0, 2.6, -0.25, 25]),        // the rival turned into the player: the rival's slam
  };
  const ok = got.rearFull === 'player rear full' && got.rearLight === 'player rear light' && got.sideFull === 'player side full' && got.sideLight === 'player side light' && got.rub === 'rub' && got.rivals === 'rival side full';
  check('slam', ok, Object.entries(got).map(([k, v]) => `${k}: ${v}`).join('; ') + ' (player rear full, player rear light, player side full, player side light, rub, rival side full)');
}

if (want('takedown-rules')) {
  // the rules on their own, with made-up contacts: the player's car 10 m/s faster into a rival's tail
  const car = (x, v) => ({ x, z: 0, h: 0, vx: v, vz: 0, speed: v, spec: { xMin: -1, length: 4.8 }, cgX: 1.4 });
  const me = { car: car(0, 30) };
  const R = RaceRules.create(), log = [];
  const rival = (name) => ({ name, body: { car: car(5, 20) } });
  const slam = (r, t) => R.contact({ a: me, b: r.body, kind: 'car', vn: 10, x: 2.45, z: 0, nx: -1, nz: 0, ua: 30, ub: -20 }, me, r, t);
  const upd = (t) => R.update(t).map(u => `${u.kind} ${u.r.name}${u.psyche ? ' psyche' : ''}${u.double ? ' double' : ''}${u.kind === 'takedown' ? ' spree ' + u.spree : ''}`);
  const [r1, r2, r3, r4, r5, r6, r7, r8, r9, r10] = 'r1 r2 r3 r4 r5 r6 r7 r8 r9 r10'.split(' ').map(rival);
  const s1 = slam(r1, 0);
  log.push(['full shunt', s1 && s1.type === 'rear' && s1.full]);
  log.push(['cooldown', slam(r1, 0.5) === null]);
  log.push(['fragile: a 2 m/s touch wrecks', R.rivalContact({ vn: 2 }, r1, 0.6) === true && R.wrecked(r1, 0.6) === true]);
  log.push(['not yet counted', upd(1.0).length === 0]);
  log.push(['counts 0.5 s later', upd(1.1).join() === 'takedown r1 spree 1']);
  slam(r2, 1.2); R.rivalContact({ vn: 2 }, r2, 1.5); R.wrecked(r2, 1.5);
  log.push(['double', upd(2.0).join() === 'takedown r2 double spree 2']);
  slam(r3, 10); R.rivalContact({ vn: 2 }, r3, 10.3); R.wrecked(r3, 10.3); R.playerCrashed(10.5);
  log.push(['lost to a crash', upd(10.9).length === 0 && upd(12).length === 0]);
  slam(r4, 20);
  log.push(['a 3 m/s touch after the fragile second: no wreck', R.rivalContact({ vn: 3 }, r4, 21.2) === false]);
  log.push(['denied when the window ends', upd(21.5).length === 0 && upd(22.0).join() === 'denied r4']);
  slam(r5, 30);
  log.push(['no touch: not denied', upd(32.1).length === 0]);
  const near = { car: car(5, 25) }; r6.body.car = car(10, 25);
  R.tail(near, r6, 40);
  log.push(['psyche-out', R.wrecked(r6, 40.5) === true && upd(41.0).join() === 'takedown r6 psyche spree 1']);
  for (const [r, t] of [[r7, 80], [r8, 85], [r9, 90]]) { slam(r, t); R.rivalContact({ vn: 2 }, r, t + 0.2); R.wrecked(r, t + 0.2); }
  const spree = [upd(80.7), upd(85.7), upd(90.7)].map(x => x.join()).join(' / ');
  log.push(['spree', spree === 'takedown r7 spree 1 / takedown r8 spree 2 / takedown r9 spree 3']);
  slam(r10, 120);
  log.push(['a wreck after the window is no takedown', R.wrecked(r10, 123) === false]);
  // the rival drives into the player (it is the faster toward the other)
  const rivalSlam = (Rr, r, t) => Rr.contact({ a: r.body, b: me, kind: 'car', vn: 10, x: 2.45, z: 0, nx: 1, nz: 0, ua: 30, ub: -20 }, me, r, t);
  const R2 = RaceRules.create(), rv = rival('rv');
  const s2 = rivalSlam(R2, rv, 0);
  log.push(["a rival's full slam on the player", !!s2 && s2.by === 'rival' && s2.full]);
  log.push(['taken down by it', R2.playerCrashed(1.0) === rv && R2.revenge === rv]);
  R2.contact({ a: me, b: rv.body, kind: 'car', vn: 10, x: 2.45, z: 0, nx: -1, nz: 0, ua: 30, ub: -20 }, me, rv, 20); R2.rivalContact({ vn: 2 }, rv, 20.3); R2.wrecked(rv, 20.3);
  const rev = R2.update(20.8);
  log.push(['revenge', rev.length === 1 && rev[0].revenge === true && R2.revenge === null]);
  const R3 = RaceRules.create(), rx = rival('rx');
  rivalSlam(R3, rx, 0);
  log.push(['a crash after the window is no one\'s', R3.playerCrashed(2.5) === null && R3.revenge === null]);
  const R4 = RaceRules.create(), ry = rival('ry'), rz = rival('rz');
  rivalSlam(R4, ry, 0); R4.playerContact(2, 0.5);
  log.push(['lucky escape', R4.update(1.0).length === 0 && R4.update(2.0).map(u => u.kind).join() === 'lucky']);
  rivalSlam(R4, rz, 10);
  log.push(['no touch: no lucky escape', R4.update(12.1).length === 0]);
  const bad = log.filter(([, ok]) => !ok).map(([k]) => k);
  check('takedown-rules', !bad.length, `${log.length - bad.length}/${log.length} rules hold${bad.length ? '; failing: ' + bad.join(', ') : ''}`);
}

if (want('shove')) {
  // the player's car beside another at 25 m/s, turned 0.12 rad into it; once they touch it steers
  // into it (or holds the wheel straight): how far the other car is pushed sideways in 1.5 s
  const push = (steer) => {
    const W = RaceWorld.create({ collidersNear: () => [] }), A = RaceCar.create(Veh.get('lexus')), B = RaceCar.create(Veh.get('mustang'));
    A.place(0, 0, 0.12, 25); B.place(0, 2.6, 0, 25);
    const a = W.add(A); W.add(B);
    let touched = false, vside = 0;
    for (let i = 0; i < 240 * 1.5; i++) {
      for (const e of W.step(1 / 240, (x) => x === a ? { steer: touched ? steer : 0, throttle: 0.4 } : { throttle: 0.4 })) if (e.kind === 'car') touched = true;
      vside = Math.max(vside, B.vz);
    }
    return { d: B.z - 2.6, vside };
  };
  const into = push(0.6), straight = push(0);
  check('shove', into.d > straight.d * 1.5 && into.vside > 7, `pushed ${into.d.toFixed(2)} m steering into it, ${straight.d.toFixed(2)} m holding straight (at least 1.5 times); up to ${into.vside.toFixed(1)} m/s sideways (over 7)`);
}

if (want('attack')) {
  // the player's car (driven by the rivals' AI) on the first straight, past its ramp, and one rival
  // 15 m behind in the kerb lane, both at 90 km/h; attacks allowed, no traffic
  const specs = { lexus: Veh.get('lexus'), mustang: Veh.get('mustang') };
  const run = (aggr) => {
    const world = RaceWorld.create(level), s0 = 235, q0 = level.poseAt(s0, 5.25), p0 = level.poseAt(s0 + 15, 1.75);
    const ai = RaceAI.createRivals(level, world, { grid: [{ key: 'mustang', x: q0.x, z: q0.z, h: q0.h, s: s0, lane: 5.25, skill: 1, paint: 0, name: 'R', aggr }], specs, seed: 3 });
    ai.rivals[0].body.car.place(q0.x, q0.z, q0.h, 25);
    const pc = RaceCar.create(specs.lexus); pc.place(p0.x, p0.z, p0.h, 25);
    const me = world.add(pc, { kind: 'player' }), pilot = ai.adopt(me, 1.75, 0.9);
    const none = { cars: [] }, ctxPilot = { traffic: none, racing: true, player: null, lead: () => 0 };
    const ctx = { traffic: none, racing: true, player: me, lead: () => 0, attack: () => true };
    for (let i = 0; i < 240 * 8; i++) {
      for (const e of world.step(1 / 240, (b) => b === me ? ai.drive(pilot, 1 / 240, ctxPilot) : ai.drive(b.rival, 1 / 240, ctx))) {
        if (e.kind === 'car' && RaceRules.attacker(e).rival) return { t: i / 240, vn: e.vn };
      }
    }
    return null;
  };
  const hot = run(1), calm = run(0);
  check('attack', !!hot && !calm, `aggressive rival: ${hot ? `drove into the player at ${hot.t.toFixed(1)} s, ${hot.vn.toFixed(1)} m/s` : 'never touched the player'} (must); calm rival: ${calm ? `drove into the player at ${calm.t.toFixed(1)} s` : 'never did'} (must not)`);
}

if (want('reverse')) {
  // brake held from a standstill: when 30 km/h backwards is reached, and the speed after 10 s
  const flat = { collidersNear: () => [], groundAt: (x, z, o = {}) => { o.h = 0; o.gx = 0; o.gz = 0; return o; }, terrain: () => 0 };
  const back = (key, arcade) => {
    const W = RaceWorld.create(flat), car = RaceCar.create(Veh.get(key)); car.arcade = arcade;
    car.place(0, 0, 0, 0); W.add(car);
    let t30 = Infinity;
    for (let i = 0; i < 240 * 10; i++) { W.step(1 / 240, () => ({ brake: 1 })); if (-car.forward * 3.6 >= 30 && t30 === Infinity) t30 = (i + 1) / 240; }
    return { t30, top: -car.forward * 3.6 };
  };
  const L = back('lexus', true), M = back('mustang', true), rival = back('lexus', false);
  check('reverse', L.t30 < 2 && M.t30 < 2 && L.top <= 60 && M.top <= 60 && rival.t30 > 2,
    `the player's Lexus 30 km/h backwards in ${L.t30.toFixed(1)} s, the Mustang in ${M.t30.toFixed(1)} s (under 2), top ${L.top.toFixed(0)} and ${M.top.toFixed(0)} km/h (at most 60); a rival's Lexus ${rival.t30.toFixed(1)} s (over 2: unchanged)`);
}

if (want('drift')) {
  const run = (key, arcade) => {
    const car = RaceCar.create(Veh.get(key));
    car.arcade = arcade; car.place(0, 0, 0, 25);
    let held = 0, maxSlip = 0, kept = 0, back = -1;
    for (let i = 0; i < 240 * 5; i++) {
      const t = i / 240;
      car.step(1 / 240, t < 0.15 ? { brake: 1, steer: 1 } : t < 2.65 ? { throttle: 0.7, steer: 1 } : { throttle: 0.5, steer: 0 });
      const deg = Math.abs(car.sideSlip) * 180 / Math.PI;
      if (t >= 0.15 && t < 2.65) { if (car.mode === 'drift' && deg >= 20 && deg <= 45) held += 1 / 240; maxSlip = Math.max(maxSlip, deg); }
      if (i === Math.round(2.65 * 240)) kept = car.speed / 25;
      if (t > 2.65 && back < 0 && car.mode === 'grip' && deg < 6) back = t - 2.65;
    }
    return { held, maxSlip, kept, back };
  };
  const lx = run('lexus', true), mu = run('mustang', true), rv = run('lexus', false);
  const good = (d) => d.held >= 1.5 && d.kept > 0.8 && d.back >= 0 && d.back < 1.5;
  const fmt = (d) => `${d.held.toFixed(1)} s at 20-45 degrees (up to ${d.maxSlip.toFixed(0)}), ${(d.kept * 100).toFixed(0)}% of the speed kept, straight ${d.back < 0 ? 'never' : d.back.toFixed(1) + ' s'} after letting go`;
  check('drift', good(lx) && good(mu) && rv.maxSlip < 10,
    `Lexus: ${fmt(lx)}; Mustang: ${fmt(mu)} (at least 1.5 s, over 80%, within 1.5 s); a rival's Lexus: slides up to ${rv.maxSlip.toFixed(0)} degrees (under 10: no drift)`);
}

if (want('score')) {
  const P = RaceScore.POINTS, U = RaceScore.RUNS, S = RaceScore.create(), log = [];
  // a chain of three near misses (the third oncoming), banked once 2.5 s pass without another
  S.nearMiss('near', 1); S.nearMiss('near', 2.5); S.nearMiss('oncoming', 4);
  log.push(['a chain of three', S.chain === 3 && S.update(6.4) === null]);
  const ch = S.update(6.6);
  log.push(['banked when it runs out', !!ch && ch.n === 3 && ch.pts === P.near + 2 * P.near + 3 * P.oncoming && S.score === ch.pts]);
  // an oncoming run: nothing before its minimum, then the metres so far at once, banked when it ends
  let b1 = 0; for (let i = 0; i < 39; i++) b1 += S.step('oncoming', true, 1).boost;
  const at = S.step('oncoming', true, 2).boost;   // 41 m
  log.push(['no boost before the minimum, then the backlog', b1 === 0 && Math.abs(at - 41 * U.oncoming.boost) < 1e-9 && S.run('oncoming') === 41]);
  const before = S.score, end = S.step('oncoming', false, 0);
  log.push(['banked when the run ends', end.banked === Math.round(41 * U.oncoming.pts) && S.score === before + end.banked]);
  log.push(['a run short of its minimum scores nothing', (() => { for (let i = 0; i < 10; i++) S.step('drift', true, 1); return S.step('drift', false, 0).banked === 0; })()]);
  // a crash loses the chain and the run under way
  const s0 = S.score;
  S.nearMiss('near', 20); S.nearMiss('near', 21); for (let i = 0; i < 30; i++) S.step('drift', true, 1);
  S.crashed();
  log.push(['a crash loses what is not banked', S.update(30) === null && S.step('drift', false, 0).banked === 0 && S.score === s0]);
  // takedowns: plain, double, a spree of four, revenge, psyche-out
  const t0 = S.score;
  const got = S.takedown({}) + S.takedown({ double: true, spree: 2 }) + S.takedown({ spree: 4 }) + S.takedown({ revenge: true, spree: 1 }) + S.takedown({ psyche: true, spree: 1 });
  log.push(['takedown points', got === P.takedown + (P.takedown + P.double) + (P.takedown + 2 * P.spree) + (P.takedown + P.revenge) + P.psyche && S.score === t0 + got]);
  S.slam(true); S.slam(false); S.lucky(); S.prop();
  S.step('air', true, 30); S.finish(40);
  const sum = S.breakdown().reduce((a, r) => a + r.pts, 0);
  log.push(['the breakdown sums to the score', sum === S.score && S.breakdown().some(r => r.kind === 'air')]);
  const bad = log.filter(([, ok]) => !ok).map(([k]) => k);
  check('score', !bad.length, `${log.length - bad.length}/${log.length} hold${bad.length ? '; failing: ' + bad.join(', ') : ''} (final score ${S.score})`);
}

// ---------------------------------------------------------------- the rigs (rigs.js)
const FLATL = { groundAt: (x, z, o = {}) => { o.h = 0; o.gx = 0; o.gz = 0; return o; }, terrain: () => 0, collidersNear: () => [] };
if (want('rig-ducati')) {
  const S = RaceRigs.spec('ducati'), m = RaceCar.measure(S);
  const b = RaceCar.create(S); b.place(0, 0, 0, 25);
  for (let i = 0; i < 240 * 4; i++) b.step(1 / 240, { steer: 0.4, throttle: b.forward < 25 ? 0.6 : 0.05 });
  const lean = b.lean, want2 = Math.atan(b.ay / 9.81);
  const w = RaceCar.create(S); w.place(0, 0, 0, 0);
  let wMax = 0; for (let i = 0; i < 240 * 1.5; i++) { w.step(1 / 240, { throttle: 1 }); wMax = Math.max(wMax, w.wheelie); }
  for (let i = 0; i < 240 * 2; i++) w.step(1 / 240, { throttle: 0 });
  const sl = RaceCar.create(S); sl.place(0, 0, 0, 40); let nan = false;
  for (let i = 0; i < 240 * 8; i++) { sl.step(1 / 240, { steer: Math.sin(i / 60) > 0 ? 1 : -1, throttle: 1, brake: i % 480 < 30 ? 1 : 0 }); if (![sl.x, sl.z, sl.h, sl.lean, sl.wheelie].every(Number.isFinite)) nan = true; }
  // and in the world, over its hills and kerbs
  const W = RaceWorld.create(level), d = RaceCar.create(S), p = level.poseAt(200, 1.75);
  d.place(p.x, p.z, p.h, 15); W.add(d, { kind: 'player' });
  for (let i = 0; i < 240 * 3; i++) { W.step(1 / 240, () => ({ steer: 0.3, throttle: 0.2 })); if (![d.y, d.gRoll, d.gPitch, d.kerbY, d.lean].every(Number.isFinite)) nan = true; }
  check('rig-ducati', m.t100 >= 3.0 && m.t100 <= 3.6 && m.top >= 221 && m.top <= 239 && Math.abs(lean - want2) < 0.02 && wMax > 0.05 && w.wheelie < 0.01 && !nan,
    `0-100 km/h ${m.t100.toFixed(2)} s (3.0-3.6), top ${m.top.toFixed(0)} km/h (221-239); lean ${(lean * 180 / Math.PI).toFixed(1)} deg at ${(b.ay / 9.81).toFixed(2)} g (atan: ${(want2 * 180 / Math.PI).toFixed(1)}); wheelie up to ${(wMax * 180 / Math.PI).toFixed(1)} deg, ${(w.wheelie * 180 / Math.PI).toFixed(1)} after (settled); slalom or street NaN: ${nan}`);
}
if (want('rig-osprey')) {
  const S = RaceRigs.spec('osprey'), m = RaceCar.measure(S);
  const W = RaceWorld.create(level), d = RaceCar.create(S), p = level.poseAt(200, 1.75);
  d.place(p.x, p.z, p.h, 0); W.add(d, { kind: 'player' });
  for (let i = 0; i < 240 * 2; i++) W.step(1 / 240, () => ({}));
  const hover = d.y - level.groundAt(d.x, d.z, {}).h;
  // along the circuit at 25 m/s over hills and the ramps: its height over the ground, airborne ever?
  // (on a ramp the ground steps up a metre at once: the hover catches up; measured away from them)
  let worst = 0, air = false, rampT = -9, ramps = 0;
  for (let i = 0; i < 240 * 40; i++) {
    const f = level.nearest(d.x, d.z), q = level.poseAt(f.s + 12, 1.75), err = Math.atan2(q.z - d.z, q.x - d.x) - d.h;
    W.step(1 / 240, () => ({ steer: Math.max(-1, Math.min(1, Math.atan2(Math.sin(err), Math.cos(err)) * 2)), throttle: d.forward < 25 ? 0.7 : 0 }));
    if (d.air) air = true;
    const g = level.groundAt(d.x, d.z, {}).h;
    if (g - level.terrain(d.x, d.z) > 0.05) { if (i / 240 - rampT > 1.5) ramps++; rampT = i / 240; }
    if (i > 240 * 2 && i / 240 - rampT > 1.5) worst = Math.max(worst, Math.abs(d.y - g - 0.6));
  }
  const slip = (spec) => { const c = RaceCar.create(spec); c.place(0, 0, 0, 30); let mx = 0; for (let i = 0; i < 240 * 3; i++) { c.step(1 / 240, { steer: 1, throttle: 0.5 }); mx = Math.max(mx, Math.abs(c.sideSlip)); } return mx; };
  const sD = slip(S), sL = slip(Veh.get('lexus'));
  check('rig-osprey', Math.abs(hover - 0.6) < 0.02 && worst < 0.1 && ramps > 0 && !air && sD > sL && m.top >= 135 && m.top <= 145,
    `hovers ${hover.toFixed(3)} m up (0.60 ± 0.02); along the circuit at 90 km/h its height over the hills off 0.6 m by ${worst.toFixed(2)} m at most (under 0.1), ${ramps} ramps crossed, airborne: ${air} (never); slides to ${(sD * 180 / Math.PI).toFixed(0)} deg (the Lexus ${(sL * 180 / Math.PI).toFixed(0)}); top ${m.top.toFixed(0)} km/h (135-145)`);
}
if (want('rig-hop')) {
  const S = RaceRigs.spec('osprey');
  const run = (obstacle, hopAt) => {
    const lvl = Object.assign({}, FLATL, { collidersNear: () => obstacle.wall ? [obstacle.wall] : [] });
    const W = RaceWorld.create(lvl), d = RaceCar.create(S); d.place(0, 0, 0, 15); const db = W.add(d, { kind: 'player' });
    if (obstacle.car) { const L = RaceCar.create(Veh.get('lexus')); L.place(12, 0, 0, 0); W.add(L, { kind: 'traffic' }); }
    let hits = 0;
    for (let i = 0; i < 240 * 2; i++) hits += W.step(1 / 240, (b) => b === db ? { throttle: 0.3, handbrake: hopAt >= 0 && i >= hopAt && i < hopAt + 8 ? 1 : 0 } : {}).filter(e => e.kind !== 'land').length;
    return { hits, d };
  };
  const car0 = run({ car: true }, -1), car1 = run({ car: true }, 60);
  const barrier = { box: true, x: 12, z: 0, hx: 0.3, hz: 4, angle: 0, height: 1.1 }, post = { box: false, x: 12, z: 0, r: 0.3, height: 6 };
  const bar0 = run({ wall: barrier }, -1), bar1 = run({ wall: barrier }, 60), post1 = run({ wall: post }, 60);
  const c = RaceCar.create(S); c.place(0, 0, 0, 0); c.step(1 / 240, { handbrake: 1 }); const first = c.hopT > 0; c.hopT = 0; c.step(1 / 240, { handbrake: 0 }); c.step(1 / 240, { handbrake: 1 }); const again = c.hopT > 0;
  check('rig-hop', car0.hits > 0 && car1.hits === 0 && bar0.hits > 0 && bar1.hits === 0 && post1.hits > 0 && first && !again,
    `into a stopped Lexus: ${car0.hits} contacts, hopping ${car1.hits} (must be 0); a 1.1 m barrier: ${bar0.hits}, hopping ${bar1.hits} (must be 0); a post, hopping: ${post1.hits} (must hit); hops: ${first}, again within the cooldown: ${again} (must not)`);
}
if (want('rig-type87')) {
  const S = RaceRigs.spec('type87'), m = RaceCar.measure(S);
  const c = RaceCar.create(S); c.place(0, 0, 0, 0); let t = 0;
  while (c.h < Math.PI / 2 && t < 10) { c.step(1 / 240, { steer: 1 }); t += 1 / 240; }
  const moved = Math.hypot(c.x - c.cgX, c.z);
  const W = RaceWorld.create(FLATL), k = RaceCar.create(S); k.place(0, 0, 0, 15); const kb = W.add(k, { kind: 'player' });
  const L = RaceCar.create(Veh.get('lexus')); L.place(8, 0.0, 0, 0); W.add(L, { kind: 'traffic' });
  const x0 = L.x; for (let i = 0; i < 240 * 1.5; i++) W.step(1 / 240, (b) => b === kb ? { throttle: 1 } : {});
  const shoved = L.x - x0, kept = k.forward / 15;
  const W2 = RaceWorld.create(FLATL), a = RaceCar.create(Veh.get('lexus')), b2 = W2.add(a, { kind: 'player' }), reach0 = b2.reach;
  b2.car = RaceCar.create(S); W2.respec(b2);
  check('rig-type87', m.top >= 96 && m.top <= 104 && t >= 1.5 && t <= 4 && shoved > 3 && kept > 0.7 && b2.reach > reach0 + 0.5 && b2.top === S.height,
    `top ${m.top.toFixed(1)} km/h (96-104); 90 degrees on the spot in ${t.toFixed(2)} s (1.5-4), drifting ${moved.toFixed(2)} m; a stopped Lexus shoved ${shoved.toFixed(1)} m (over 3) keeping ${(kept * 100).toFixed(0)}% of 54 km/h (over 70%); respec: reach ${reach0.toFixed(2)} -> ${b2.reach.toFixed(2)} m, height ${b2.top} m`);
}
if (want('rig-armour')) {
  const S = RaceRigs.spec('type87'), tank = { car: RaceCar.create(S) }, lexus = { car: RaceCar.create(Veh.get('lexus')) };
  const carHit = { kind: 'car', vn: 15, a: tank, b: lexus }, wall = { kind: 'wall', vn: 15, sq: 1 };
  const dCar = RaceWorld.hitDamage(carHit, tank), dWall = RaceWorld.hitDamage(wall, tank), dWallL = RaceWorld.hitDamage(wall, lexus), dCarL = RaceWorld.hitDamage(Object.assign({}, carHit, { a: lexus, b: tank }), lexus);
  check('rig-armour', dCar === 0 && Math.abs(dWall - 0.25 * dWallL) < 1e-12 && dCarL > 0,
    `a 15 m/s car hit: the tank ${dCar.toFixed(3)} (must be 0), the Lexus it hit ${dCarL.toFixed(3)}; a 15 m/s wall: the tank ${dWall.toFixed(3)}, a quarter of the Lexus's ${dWallL.toFixed(3)}`);
}
if (want('rig-crash')) {
  const mk = (key, kmh) => {
    const c = RaceCar.create(RaceRigs.spec(key)), p = level.poseAt(300, 1.75);
    c.place(p.x, p.z, p.h, kmh / 3.6); c.y = level.groundAt(c.x, c.z, {}).h + (key === 'osprey' ? 0.6 : 0);
    const other = { x: p.x + Math.cos(p.h) * 4, z: p.z + Math.sin(p.h) * 4, hx: 2.4, hz: 0.95, angle: p.h + Math.PI / 2, height: 1.6 };
    const t0 = process.hrtime.bigint(), cr = RaceRigs.crash({ level, car: c, other, W: Wrecks });
    return { cr, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
  };
  // its time: the compiler needs about ten runs to settle, then the best of twenty (another program
  // taking the processor can only make a run longer)
  let best = Infinity;
  for (let i = 0; i < 30; i++) { const { ms } = mk('ducati', 100); if (i >= 10) best = Math.min(best, ms); }
  const a = mk('ducati', 100), b = mk('ducati', 100), fast = mk('ducati', 230), drone = mk('osprey', 100);
  const V = a.cr.unitView(0), off = a.cr.debris.map(d => d.name);
  const lowest = Math.min(...V.frames.poses.flatMap(ps => ps.filter(Boolean).map(q => q[1] - level.groundAt(q[0], q[2], {}).h)));
  const same = JSON.stringify(V.frames.poses) === JSON.stringify(b.cr.unitView(0).frames.poses);
  const v0 = Math.hypot(...[0, 1].map(i => (fast.cr.F.axes[2][i * 2] - fast.cr.F.axes[1][i * 2]) / (fast.cr.F.t[2] - fast.cr.F.t[1])));
  const arms = drone.cr.debris.filter(d => d.name.startsWith('BREAK_Arm')).length;
  check('rig-crash', off.includes('RIDER_Rider') && off.length >= 3 && lowest > -0.2 && same && best < 40 && v0 * 3.6 > 225 && arms === 6,
    `motorcycle at 100 km/h into a parked car: off ${off.map(n => n.replace(/^[A-Z]+_/, '')).join(', ')}; lowest point ${lowest.toFixed(2)} m (above -0.2); the same twice: ${same}; ${best.toFixed(1)} ms (the best of twenty runs, under 40); at 230 km/h it moves at ${(v0 * 3.6).toFixed(0)} km/h before the hit (no cap under it); the drone lost ${arms} of 6 arms`);
}

if (want('rig-rider')) {
  RaceRigs.spec('ducati');
  const R = RaceRigs.RIDER, N = R.seg.length, DEG = 180 / Math.PI, V3 = (a, b, s) => a.map((x, k) => x + s * b[k]);
  const flat = (near) => ({ groundAt: (x, z, o) => Object.assign(o || {}, { h: 0, gx: 0, gz: 0 }), terrain: () => 0, collidersNear: () => near });
  // what's in the way, the bike's nose 1.1 m ahead of its middle
  const wall = { box: true, x: 5, z: 0, hx: 2, hz: 20, angle: 0, height: 20 }, side = { box: true, x: 20, z: 3, hx: 19, hz: 2, angle: 0.12, height: 10 };
  const car = { x: 4, z: 0, hx: 2.4, hz: 0.95, angle: Math.PI / 2, height: 1.45 };
  const cases = [['open road', []], ['car', [Object.assign({ box: true }, car)]], ['wall', [wall]], ['glancing', [side]]];
  // the body by itself, until it's at rest
  const worst = { gain: 0, gap: 0, over: 0, low: 0, late: -9 }; let slept = true, moved = true;
  for (const [, near] of cases) for (const kmh of [60, 100, 150, 230]) {
    const v = kmh / 3.6, pivot = [-0.22, 0.95, 0], r = RaceRigs.rider({ world: flat(near), massKg: 80, p: pivot, pivot, q: [0, 0, 0, 1], v: [v, 0, 0], w: [0.3, 0, -1], W: Wrecks });
    const E0 = r.energy(), slide = v / (0.6 * 9.81); let least = E0, t = 0, turned = 0;
    for (; t < slide + 6 && !r.asleep; t += 1 / 120) {
      r.step(1 / 120);
      const E = r.energy(); worst.gain = Math.max(worst.gain, (E - least) / E0); least = Math.min(least, E);
      worst.low = Math.min(worst.low, r.clear());
      for (let i = 1; i < N; i++) {
        worst.gap = Math.max(worst.gap, r.gap(i)); const a = r.angles(i);
        for (let k = 0; k < 3; k++) { worst.over = Math.max(worst.over, (Math.abs(a[k]) - R.joints[i].lim[k]) * DEG); if (t < 0.3) turned = Math.max(turned, Math.abs(r.W[3 * i + k])); }
      }
    }
    if (!r.asleep) slept = false;
    if (near.length && !(turned > 5)) moved = false;
    worst.late = Math.max(worst.late, t - slide);
  }
  check('rig-rider', worst.gain < 0.001 && worst.gap < 0.025 && worst.over < 15 && worst.low > -0.08 && slept && moved && worst.late < 3,
    `off the bike at 60-230 km/h, open road, car, wall, glancing: energy gained ${(worst.gain * 100).toFixed(3)}% (under 0.1), joints apart ${(worst.gap * 1000).toFixed(0)} mm (under 25), past their stops ${worst.over.toFixed(1)} degrees (under 15), lowest ${worst.low.toFixed(3)} m (above -0.08), limbs flung by each hit: ${moved}, at rest: ${slept}, ${worst.late.toFixed(1)} s after a plain slide's time (under 3)`);
  // as drawn: the recorded frames, put together again segment by segment as the skeleton does
  const run = (kmh, other, near) => {
    const c = RaceCar.create(RaceRigs.spec('ducati')); c.place(0, 0, 0, kmh / 3.6); c.y = 0;
    return RaceRigs.crash({ level: flat(near), car: c, other, W: Wrecks }).unitView(0);
  };
  const { qmul, conj, rot, fromAxes } = Wrecks, mid = R.joints.map(j => j && conj(fromAxes(...j.middle))), pivot = RaceRigs.spec('ducati').parts.find(p => p.name === 'RIDER_Rider').pivot;
  let past = -99, under = 9, same = true, one = true, frames = 0; const bends = [4, 6, 8, 10].map(() => 0);
  for (const [name, near] of cases.slice(1)) for (const kmh of [60, 100, 150, 230]) {
    const go = () => run(kmh, name === 'car' ? car : null, name === 'car' ? [] : near), V = go(), W2 = go(), at = V.pieces.indexOf('RIDER_Rider') + 1;
    const all = (v) => JSON.stringify([v.frames.poses, v.frames.limbs.map(l => l && [...l])]);
    if (all(V) !== all(W2)) same = false;
    V.frames.limbs.forEach((L, k) => {
      if (!L) return;
      frames++;
      const pose = V.frames.poses[k][at], q = [pose.slice(3)], p = [pose.slice(0, 3)];
      for (let i = 1; i < N; i++) {
        const a = R.seg[i][1], J = R.joints[i], own = [...L.slice(4 * i - 4, 4 * i)], t = qmul(own, mid[i]), s = Math.hypot(t[0], t[1], t[2]), g = s > 1e-9 ? 2 * Math.atan2(s, Math.abs(t[3])) / s * Math.sign(t[3] || 1) : 2;
        const ang = J.axes.map(A => g * (A[0] * t[0] + A[1] * t[1] + A[2] * t[2]));
        ang.forEach((x, n) => { past = Math.max(past, (Math.abs(x) - J.lim[n]) * DEG); });
        // an elbow's or a knee's bend from straight: forearms forward, shanks back
        const h = [4, 6, 8, 10].indexOf(i);
        if (h >= 0) { const bend = (ang[0] * (h < 2 ? 1 : -1) + J.lim[0]) * DEG; if (!(bend > -0.5)) one = false; bends[h] = Math.max(bends[h], bend); }
        q[i] = qmul(q[a], own); p[i] = V3(p[a], rot(q[a], V3(J.at, a ? R.joints[a].at : pivot, -1)), 1);
      }
      for (const [i, c, r] of R.touch) under = Math.min(under, p[i][1] + rot(q[i], V3(c, i ? R.joints[i].at : pivot, -1))[1] - r);
    });
  }
  check('rig-rider-drawn', past < 0.1 && one && Math.min(...bends) > 30 && under > -0.03 && same && frames > 1000,
    `${frames} frames of 12 crashes: joints past their limits by ${Math.max(0, past).toFixed(2)} degrees (under 0.1), elbows and knees bend up to ${bends.map(b => b.toFixed(0)).join(', ')} degrees (each over 30), one way only: ${one}, lowest ${under.toFixed(3)} m (above -0.03), the same twice to the bit: ${same}`);
}

if (want('slope')) {
  const V = Veh.get('lexus'), flat = V.rimRadius + 0.25 * (V.wheelRadius - V.rimRadius);   // a burst tyre's height
  // drive to p (0.4 s, so the car lies as it does in the game), then into a wall across its way
  const crash = (L, p, kmh, ground) => {
    const W = RaceWorld.create(Object.assign({}, L, { collidersNear: () => [] })), c = RaceCar.create(V), v = kmh / 3.6, ch = Math.cos(p.h), sh = Math.sin(p.h);
    c.place(p.x - ch * v * 0.4, p.z - sh * v * 0.4, p.h, v); W.add(c);
    for (let i = 0; i < 96; i++) W.step(1 / 240, () => ({ throttle: 0.3 }));
    const y0 = L.groundAt(c.x, c.z).h, g = ground === undefined ? RaceCrash.groundAround(L, c.x, c.z, c.vx, c.vz, y0) : ground, d = V.xMin + V.length - c.cgX + 2.4;
    const wall = { x: c.x + Math.cos(c.h) * d, z: c.z + Math.sin(c.h) * d, hx: 2, hz: 12, angle: c.h, height: 6 };
    const cr = RaceCrash.start({ units: [RaceCrash.unitOf(c, y0, g)], world: { boxes: [wall], cyls: [], ground: g }, duration: 1.6, damage: 'realistic' });
    while (!cr.done) cr.tick(1e9);
    const F = cr.F, X = F.pos[F.pos.length - 1], car = cr.result.units[0].car, at = (x, z) => L.groundAt(x, z).h - y0;
    let sunk = Infinity, high = Infinity, part = Infinity, resid = 0;
    for (let a = 0; a < car.n; a++) if (!car.ghost[a]) {
      const h = X[3 * a + 1] - at(X[3 * a], X[3 * a + 2]);
      sunk = Math.min(sunk, h - (car.wheel[a] ? flat : V.bodyClearance)); high = Math.min(high, h - (car.wheel[a] ? V.wheelRadius : V.bodyClearance));
    }
    for (const q of cr.debris) { const B = F.bricks[F.bricks.length - 1], o = 7 * q.body; part = Math.min(part, B[o + 1] - at(B[o], B[o + 2])); }
    for (const e of F.energy) resid = Math.min(resid, e.contactSolver / cr.result.metrics.energyInitial);
    return { sunk, high, part, resid, g, X };
  };
  // the steepest crest (the sharpest bend over the top) and slope of the tracks, along the lane
  let crest = { k: 0 }, slope = { k: 0 };
  for (const key of Object.keys(CrashLevel.LEVELS)) {
    const L = key === level.level ? level : CrashLevel.build({ level: key });
    if (!L.hills.length) continue;
    const h = (s) => { const p = L.poseAt(s, 1.75); return L.terrain(p.x, p.z); };
    for (let s = 0; s < L.length; s++) {
      const k = (2 * h(s) - h(s + 3) - h(s - 3)) / 9, m = Math.abs(h(s + 1) - h(s - 1)) / 2;
      if (k > crest.k) crest = { k, L, p: L.poseAt(s, 1.75) };
      if (m > slope.k) slope = { k: m, L, p: L.poseAt(s, 1.75) };
    }
  }
  const J = Junction.build(); let main = { k: 0, L: J };
  for (let z = -200; z < 0; z++) { const m = Math.abs(J.groundAt(3.5, z).gz); if (m > main.k) main = { k: m, L: J, p: { x: 3.5, z, h: Math.PI / 2 } }; }
  const out = []; let ok = true;
  for (const [name, c] of [[`crest (radius ${(1 / crest.k).toFixed(0)} m)`, crest], [`slope (${(slope.k * 100).toFixed(0)}%)`, slope], [`Main St (${(main.k * 100).toFixed(0)}%)`, main]]) for (const kmh of [60, 100]) {
    const r = crash(c.L, c.p, kmh);
    if (!(r.g && r.sunk >= -0.05 && r.high <= 0.05 && r.part >= -0.02 && r.resid >= -0.01)) ok = false;   // (so NaN fails)
    out.push(`${name} ${kmh} km/h ${(Math.min(0, r.sunk) * 100).toFixed(1)} to ${(Math.max(0, r.high) * 100).toFixed(1)} cm`);
  }
  // level ground with a hill further off: the same to the bit as with no ground given
  const lone = { groundAt: (x) => ({ h: 0, gx: 0, gz: 0, x }) }, p = { x: 0, z: 0, h: 0 }, N = 161, h = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < 20; i++) h[j * N + i] = 2;
  const a = crash(lone, p, 100, null), b = crash(lone, p, 100, { x0: -40, z0: -40, step: 0.5, nx: N, nz: N, h }), same = a.X.every((v, i) => v === b.X[i]);
  check('slope', ok && same && RaceCrash.groundAround(lone, 0, 0, 10, 0, 0) === null, `lowest point of the wreck above the surface: ${out.join(', ')} (within 5); level ground the same to the bit: ${same}`);
}

console.log(failures ? `\n${failures} check(s) with problems` : '\nall race checks passed');
process.exit(failures ? 1 : 0);
