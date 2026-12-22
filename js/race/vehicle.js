/* The Race game's driving physics: one car as a rigid body on flat ground (x, z position, heading,
 * velocity, yaw rate) on four tyres.
 *
 * Tyres: the lateral force follows Pacejka's Magic Formula in the slip angle, F = D sin(C atan(B a -
 * E (B a - atan(B a)))), with D = mu Fz; drive and brake forces share each tyre's grip with it (the
 * friction ellipse). Wheel loads shift with acceleration and cornering (weight transfer through the
 * centre of gravity's height). At low speed the lateral force is capped at what stops the wheel's
 * sideways slide in one step, which keeps the slip angle's 0/0 from chattering. The engine is
 * power-limited (an automatic gearbox only sets the revs, for the sound); boost raises the power.
 * Brakes have ABS; the handbrake locks the rear wheels. Steering lock narrows with speed, and an
 * assist steers into a slide, as arcade racers do. Pitch and roll are drawn, not simulated.
 *
 * The player's car (car.arcade) handles like Burnout's: the stick's travel is rate-limited (about
 * 0.2 s to full lock, at any speed) rather than the wheel's angle; boost kicks in with a surge; spin
 * dies away in the air; and it drifts. A drift starts above 60 km/h with a tap of the brake or
 * handbrake while steering, with full lock held above 135 km/h, or landing sideways. Then the rear
 * lets go, the car holds a slide angle set by the steering (counter-steer takes it in, the brake
 * widens it), and on the throttle the tyres don't slow it. It ends when the slide swings the other
 * way, when the wheel is let go with little slide left, below 43 km/h, on a hard hit or in the air.
 * An input { ooc: true } (a rival's full slam) switches the stability control off.
 *
 * The garage's rigs (spec.rig, js/race/rigs.js) drive here too. A motorcycle ('bike') is the same model
 * on its centre line (both wheels of an axle in one place, no sideways load transfer), leaning into
 * the turn as the cornering force asks and lifting its front under hard acceleration (both drawn).
 * The drone ('hover') has no tyres: thrust along its heading, drag, and little to stop it sliding
 * sideways; it turns at the rate a car's steering would give; world.js holds it 0.6 m up and the
 * handbrake makes it hop. The tank ('tracked') is governed to its top speed, grips hard sideways
 * and turns on the spot.
 *
 * Conventions (js/physics.js): heading h points along (cos h, sin h); car-local x forward, z right;
 * yaw rate = dh/dt, positive turning right. The pose (x, z) is the car model's origin; the body
 * moves about its centre of gravity, cgX ahead of that origin.
 *
 * DOM-free: global RaceCar in the browser, module.exports in Node.
 */
const RaceCar = (() => {
  'use strict';
  const G = 9.81, RHO = 1.2;
  // per model: drive layout and tuning (arcade: brisk, high top speed). The garage's other cars carry
  // theirs in their spec (js/garage.js), with optional cgf (centre of gravity's place along the
  // wheelbase from the rear axle, 0.52), launch (the drive force's cap, x weight, 0.95), rearGrip and
  // lean (the drawn body roll, x1)
  const TUNE = {
    lexus: { power: 150e3, cdA: 0.97, drive: [0.45, 0.55], grip: 1.05, hcg: 0.64, steer: 0.52, gears: [3.6, 2.2, 1.55, 1.18, 0.95, 0.78], final: 3.5, redline: 6600 },
    mustang: { power: 158e3, cdA: 0.84, drive: [0, 1], grip: 1.08, hcg: 0.5, steer: 0.55, gears: [3.0, 2.0, 1.5, 1.2, 1.0, 0.8], final: 3.55, redline: 7200 },
  };
  const BOOST = 1.65;          // power multiplier while boosting
  // Magic Formula shape (lateral): the rear tyres a little stiffer and grippier than the front, so the
  // car understeers gently at the limit instead of spinning (as road cars are set up)
  const MF = { front: { B: 8.5, C: 1.45, E: 0.25, mu: 1 }, rear: { B: 11, C: 1.45, E: 0.25, mu: 1.1 } };

  function create(spec, opts = {}) {
    const tune = spec.tune || TUNE[spec.key] || TUNE.lexus, kind = spec.rig || 'car';
    const hubs = spec.hubs, frontX = hubs.FL[0], rearX = hubs.RL[0], L = frontX - rearX;
    const cgX = rearX + (tune.cgf || 0.52) * L, a = frontX - cgX, b = cgX - rearX, track = 2 * Math.abs(hubs.FL[2]);
    const m = opts.massKg || spec.massKg, Izz = m * (spec.length * spec.length + spec.width * spec.width) / 12 * 0.95;
    const R = spec.wheelRadius;
    // wheels relative to the centre of gravity: [x, z, front?, drive share]
    const W = [[a, -track / 2, true], [a, track / 2, true], [-b, -track / 2, false], [-b, track / 2, false]].map(([x, z, f]) => ({
      x, z, front: f, Fz: 0, slip: 0, Fy: 0, Fx: 0, spin: 0, omega: 0, skid: 0 }));
    const car = {
      spec, key: spec.key, m, Izz, L, a, b, cgX, track, R, tune, wheels: W,
      // state at the centre of gravity
      x: 0, z: 0, h: 0, vx: 0, vz: 0, yaw: 0,
      steer: 0, throttle: 0, brake: 0, handbrake: 0, boosting: false,
      ax: 0, ay: 0,            // local acceleration (forward, right), filtered: weight transfer and body lean
      pitch: 0, roll: 0, pv: 0, rv: 0,
      gear: 1, rpm: 900, reverse: false, odometer: 0,
      drift: 0,                // 0..1: how much the car is sliding (for boost and sound)
      sideSlip: 0,             // body slip angle (rad)
      // the player's handling (see above): on?, the rate-limited stick, 'grip' or 'drift', the
      // drift's side (+1 right) and time, its blend (0..1), full lock held for, the boost's kick (1..0)
      arcade: false, steerIn: 0, mode: 'grip', driftDir: 0, driftT: 0, dg: 0, lockT: 0, kick: 0, wasAir: false,
      // a rig's: kind ('car' | 'bike' | 'hover' | 'tracked'); drawn lean and wheelie (bike); hover height
      // and the hop (world.js keeps the drone up; hop: seconds of it left, cooldown); the tracks' speeds
      kind, lean: 0, wheelie: 0, hover: kind === 'hover', hoverH: kind === 'hover' ? spec.hover.height : 0, hopT: 0, hopCool: 0, trackL: 0, trackR: 0,
      // height over hills and ramps (world.js keeps these): height of the centre of gravity's
      // ground point, vertical speed, in the air?, put back on the ground next step?, the ground's
      // (or the flight's) pitch and roll for drawing
      y: 0, vy: 0, air: false, snap: true, gPitch: 0, gRoll: 0,
      // over a kerb: the body's bounce on its springs (m, m/s; drawn on top of y), and the last strike
      // (the wheel's speed into the kerb, m/s; the game takes it and sets it back to 0)
      kerbY: 0, kerbV: 0, kerbHit: 0,
      // the model's origin (the pose the renderer and the crash solver use)
      get pose() { const c = Math.cos(car.h), s = Math.sin(car.h); return { x: car.x - c * cgX, z: car.z - s * cgX, heading: car.h }; },
      get speed() { return Math.hypot(car.vx, car.vz); },
      get forward() { return car.vx * Math.cos(car.h) + car.vz * Math.sin(car.h); },
      place(x, z, h, speed) {   // put the model's origin at (x, z) facing h, moving forward
        const c = Math.cos(h), s = Math.sin(h);
        car.x = x + c * cgX; car.z = z + s * cgX; car.h = h;
        car.vx = c * (speed || 0); car.vz = s * (speed || 0); car.yaw = 0; car.ax = car.ay = 0;
        car.pitch = car.roll = car.pv = car.rv = 0; car.steer = 0;
        car.air = false; car.vy = 0; car.snap = true; car.kerbY = car.kerbV = car.kerbHit = 0;
      },
      // driven along a path by someone else (traffic): place the model's origin and set the motion
      // (dt: the time since it was last placed, which turns the wheels)
      setKinematic(x, z, h, speed, yaw, dt = 1 / 240) {
        const c = Math.cos(h), s = Math.sin(h);
        car.x = x + c * cgX; car.z = z + s * cgX; car.h = h;
        car.vx = c * speed; car.vz = s * speed; car.yaw = yaw || 0;
        for (const w of W) w.spin += speed / R * dt;
      },
      // velocity of the model's origin (for the crash hand-over)
      originVelocity() { const c = Math.cos(car.h), s = Math.sin(car.h), px = -c * cgX, pz = -s * cgX; return [car.vx - car.yaw * pz, car.vz + car.yaw * px]; },
      step, applyImpulse,
    };

    // input: { steer -1..1 (right +), throttle 0..1, brake 0..1, handbrake 0..1, boost bool }
    function step(dt, inp) {
      if (kind === 'hover') return stepHover(dt, inp);
      if (kind === 'tracked') return stepTracked(dt, inp);
      const c = Math.cos(car.h), s = Math.sin(car.h);
      let vx = car.vx * c + car.vz * s, vz = -car.vx * s + car.vz * c;   // local: forward, right
      const v = Math.hypot(vx, vz);
      // steering: lock narrows with speed; assist steers into a slide. The player's stick travels at
      // most 5 per second (the wheel then follows it quickly); others' wheels turn at most 2.6 rad/s
      let st = inp.steer || 0;
      if (car.arcade) { car.steerIn += Math.max(-5 * dt, Math.min(5 * dt, st - car.steerIn)); st = car.steerIn; }
      const lock = tune.steer / (1 + Math.max(0, Math.abs(vx)) / 14) + 0.035;
      const slideAngle = v > 3 ? Math.atan2(vz, Math.abs(vx)) : 0;
      let target = st * lock + (v > 8 ? 0.55 * slideAngle * (1 - Math.abs(st) * 0.5) : 0);
      target = Math.max(-0.6, Math.min(0.6, target));
      const rate = (car.arcade ? 8 : 2.6) * dt;
      car.steer += Math.max(-rate, Math.min(rate, target - car.steer));
      if (car.arcade) drift(dt, inp, st, vx, slideAngle);
      // reverse when the brake is held at a standstill (the player's car: from a crawl, 3 km/h)
      if (vx < (car.arcade ? 0.95 : 0.5) && (inp.brake || 0) > 0.5 && (inp.throttle || 0) < 0.1) car.reverse = true;
      if ((inp.throttle || 0) > 0.1 || vx > 1) car.reverse = false;
      const thr = car.reverse ? (inp.brake || 0) : (inp.throttle || 0), brk = car.reverse ? 0 : (inp.brake || 0);
      car.throttle = thr; car.brake = brk; car.handbrake = inp.handbrake || 0;
      const boosting = !!inp.boost && !car.reverse;
      if (car.arcade) car.kick = boosting ? (car.boosting ? Math.max(0, car.kick - dt / 0.6) : 1) : 0;   // the player's boost: a surge as it starts
      car.boosting = boosting;
      // engine: power-limited drive force, shared between the driven wheels
      const power = tune.power * (car.boosting ? BOOST * (1 + 0.4 * car.kick) : 1);
      let drive = thr * Math.min(m * G * (tune.launch || 0.95), power / Math.max(4, Math.abs(vx)));
      if (tune.vlimit && vx > tune.vlimit * (car.boosting ? 1.15 : 1)) drive = 0;   // an electronic speed limiter (m/s)
      // reverse: 0.5 g and 40 kW; the player's car backs up briskly instead (0.8 g, 90 kW, at most 58 km/h)
      if (car.reverse) drive = car.arcade ? -thr * (vx < -16 ? 0 : Math.min(m * G * 0.8, 90e3 / Math.max(3, Math.abs(vx))))
        : -thr * Math.min(m * G * 0.5, 40e3 / Math.max(3, Math.abs(vx)));
      // wheel loads: static plus the transfer from the last step's acceleration
      const hc = tune.hcg, mg = m * G;
      const front = mg * b / car.L - m * car.ax * hc / car.L, rear = mg * a / car.L + m * car.ax * hc / car.L;
      // (a motorcycle leans instead: no load moves across it)
      const latF = kind === 'bike' ? 0 : m * car.ay * hc / car.track * 0.55, latR = kind === 'bike' ? 0 : m * car.ay * hc / car.track * 0.45;
      W[0].Fz = Math.max(0, front / 2 - latF); W[1].Fz = Math.max(0, front / 2 + latF);
      W[2].Fz = Math.max(0, rear / 2 - latR); W[3].Fz = Math.max(0, rear / 2 + latR);
      // tyre forces (local frame); in a drift the rear lets go and the brakes only bite lightly
      let Fx = 0, Fz = 0, Tq = 0, slideSum = 0;
      const sinD = Math.sin(car.steer), cosD = Math.cos(car.steer), brkT = car.mode === 'drift' ? brk * 0.3 : brk;
      for (const w of W) {
        // velocity of the contact patch: v + yaw x p (yaw turns x toward z)
        const px = w.x, pz = w.z, wvx = vx - car.yaw * pz, wvz = vz + car.yaw * px;
        const sd = w.front ? sinD : 0, cd = w.front ? cosD : 1;
        const vl = cd * wvx + sd * wvz, vs = -sd * wvx + cd * wvz;      // along and across the wheel
        const tyre = w.front ? MF.front : MF.rear;
        const mu = tune.grip * tyre.mu * (w.front ? 1 : (tune.rearGrip || 1) * (car.handbrake > 0.5 ? 0.42 : 1) * (1 - 0.4 * car.dg));
        const Fmax = car.air ? 0 : mu * w.Fz;   // no grip in the air
        // longitudinal: drive, brakes (ABS: up to the grip), rolling resistance, handbrake
        let fl = drive * (w.front ? tune.drive[0] : tune.drive[1]) / 2;
        const sgn = vl > 0.05 ? 1 : vl < -0.05 ? -1 : 0;
        fl -= sgn * (brkT * Fmax * (w.front ? 1.1 : 0.9) + 0.012 * w.Fz);
        if (!w.front && car.handbrake > 0.5) fl -= sgn * Fmax * 0.75;
        if (Math.abs(fl) > Fmax) fl = Math.sign(fl) * Fmax;
        // lateral: Magic Formula in the slip angle, within what's left of the grip (friction ellipse)
        const alpha = Math.atan2(vs, Math.abs(vl) + 0.5);
        const Ba = tyre.B * alpha;
        let fs = -Fmax * Math.sin(tyre.C * Math.atan(Ba - tyre.E * (Ba - Math.atan(Ba))));
        const left = Math.sqrt(Math.max(0, Fmax * Fmax - fl * fl));
        if (Math.abs(fs) > left) fs = Math.sign(fs) * left;
        // low speed: never more than stops the sideways slide this step
        const cap = (w.Fz / G) * Math.abs(vs) / dt;
        if (Math.abs(fs) > cap) fs = Math.sign(fs) * cap;
        w.slip = alpha; w.Fx = fl; w.Fy = fs;
        w.skid = car.air ? 0 : Math.min(1, Math.max(Math.abs(alpha) > 0.12 ? (Math.abs(alpha) - 0.12) * 4 : 0, Math.abs(fl) / (Fmax || 1) > 0.95 && brk > 0.3 ? 0.6 : 0));
        slideSum += w.skid;
        // to the car's frame, and the yaw moment about the centre of gravity
        const fx = cd * fl - sd * fs, fz = sd * fl + cd * fs;
        Fx += fx; Fz += fz; Tq += px * fz - pz * fx;
        // wheel spin (drawn): rolling, or locked under the handbrake
        w.omega = (!w.front && car.handbrake > 0.5) ? 0 : vl / R;
        w.spin += w.omega * dt;
      }
      // drifting on the throttle: the tyres' pull against the travel is mostly cancelled (it keeps its speed)
      if (car.mode === 'drift' && thr > 0.2 && v > 1) {
        const back = (Fx * vx + Fz * vz) / v;
        if (back < 0) { const f = 0.75 * thr * car.dg * back / v; Fx -= f * vx; Fz -= f * vz; }
      }
      // aerodynamic drag
      const drag = 0.5 * RHO * tune.cdA * v;
      Fx -= drag * vx; Fz -= drag * vz;
      // integrate (semi-implicit Euler), in the local frame then back to the world
      const axL = Fx / m, azL = Fz / m, dir0 = Math.atan2(vz, vx);
      vx += axL * dt; vz += azL * dt;
      car.yaw += Tq / Izz * dt;
      if (car.air && car.arcade) car.yaw *= Math.exp(-2 * dt);   // the player's spin dies away in the air
      if (car.mode === 'drift' && !car.air) {
        // a drift: turn the car with its travel, plus a pull toward the slide angle the steering asks
        // for (steering in widens it, letting go straightens the car up, counter-steering takes it in
        // faster, the brake widens it)
        const into = Math.max(0, st * car.driftDir), counter = Math.max(0, -st * car.driftDir);
        const want = Math.max(0.05, Math.min(0.75, 0.1 + 0.25 * Math.min(1, into / 0.3) + 0.3 * into - 0.4 * counter + 0.15 * brk));
        let turn = Math.atan2(vz, vx) - dir0; turn = Math.atan2(Math.sin(turn), Math.cos(turn)) / dt;   // the travel's turn rate
        const slip = Math.atan2(vz, Math.max(1, Math.abs(vx)));   // < 0: the travel left of the nose (a right-hand drift)
        car.yaw += (turn + 5 * (slip + car.driftDir * want) - car.yaw) * (1 - Math.exp(-8 * car.dg * dt));
      } else if (car.handbrake < 0.5 && !car.air && !inp.ooc) {
        // arcade stability control: hold the yaw rate near what the steering asks for (plus a margin),
        // and damp it a little when not steering, so the car tracks straight; off under the handbrake
        // (and for a moment after a rival's full slam)
        const want = vx * Math.tan(car.steer) / car.L;
        const lim = Math.min(Math.abs(want) * 1.25 + 0.15, 0.95 * tune.grip * G / Math.max(3, v) + 0.05);   // no tighter than the grip allows
        if (Math.abs(car.yaw) > lim) car.yaw += (Math.sign(car.yaw) * lim - car.yaw) * (1 - Math.exp(-6 * dt));
        if (Math.abs(inp.steer || 0) < 0.05) car.yaw *= Math.exp(-1.2 * dt);
      }
      car.vx = vx * c - vz * s; car.vz = vx * s + vz * c;
      car.x += car.vx * dt; car.z += car.vz * dt;
      car.h += car.yaw * dt;
      car.odometer += v * dt;
      // filtered accelerations felt in the car (tyre and drag forces / mass): weight transfer, body lean
      const k = 1 - Math.exp(-dt / 0.08);
      car.ax += (axL - car.ax) * k;
      car.ay += (azL - car.ay) * k;
      // body pitch and roll (drawn): a damped spring driven by the accelerations
      const pt = -car.ax * 0.0045 * (tune.lean || 1), rt = car.ay * 0.006 * (tune.lean || 1);
      car.pv += ((pt - car.pitch) * 120 - car.pv * 14) * dt; car.pitch += car.pv * dt;
      car.rv += ((rt - car.roll) * 100 - car.rv * 12) * dt; car.roll += car.rv * dt;
      car.sideSlip = v > 2 ? Math.atan2(vz, Math.abs(vx)) : 0;
      if (kind === 'bike') {
        // the lean that balances the cornering force (up to 55 degrees), and a wheelie under hard acceleration
        car.lean = Math.max(-0.96, Math.min(0.96, Math.atan(car.ay / G)));
        const wantW = car.air ? 0 : Math.max(0, Math.min(0.35, (car.ax / G - 0.7) * 1.2));
        car.wheelie += (wantW - car.wheelie) * (1 - Math.exp(-dt * (wantW > car.wheelie ? 3 : 6)));
      }
      car.drift = Math.min(1, slideSum / 2);
      if (car.mode === 'drift') car.drift = Math.max(car.drift, 0.6 * car.dg);
      // gearbox: revs from the road speed (for the sound)
      const gr = tune.gears, wheelRpm = Math.abs(vx) / R * 60 / (2 * Math.PI);
      let rpm = wheelRpm * gr[car.gear - 1] * tune.final;
      if (rpm > tune.redline - 300 && car.gear < gr.length) car.gear++;
      else if (rpm < 2600 && car.gear > 1) car.gear--;
      rpm = wheelRpm * gr[car.gear - 1] * tune.final;
      car.rpm = Math.max(900 + 1400 * thr * (car.gear === 1 ? 1 : 0.4), Math.min(tune.redline, rpm));
    }

    // the player's drift: start, carry on or end it (st: the stick, vx: the forward speed, slip: the
    // body's slip angle, < 0 with the travel left of the nose), and blend it in and out over 0.3 s
    function drift(dt, inp, st, vx, slip) {
      const ground = !car.air;
      if (car.mode !== 'drift') {
        car.lockT = Math.abs(st) > 0.9 && vx > 38 ? car.lockT + dt : 0;
        const tap = (inp.handbrake || 0) > 0.5 || (inp.brake || 0) > 0.3;
        const landed = car.wasAir && ground && Math.abs(slip) > 0.35;
        if (ground && vx > 17 && ((tap && Math.abs(st) > 0.4) || car.lockT > 0.3 || landed)) {
          car.mode = 'drift'; car.driftT = 0; car.driftDir = landed ? -Math.sign(slip) : Math.sign(st);
        }
      } else {
        car.driftT += dt;
        const into = st * car.driftDir, swung = slip * car.driftDir > 0.05;   // the slide has swung the other way
        if (!ground || vx < 12 || (car.driftT > 0.5 && swung && into < 0.2) || (car.driftT > 0.4 && Math.abs(st) < 0.1 && -slip * car.driftDir < 0.12)) car.mode = 'grip';
      }
      car.dg += ((car.mode === 'drift' ? 1 : 0) - car.dg) * (1 - Math.exp(-dt / 0.3));
      car.wasAir = car.air;
    }

    // the stick (rate-limited for the player) and the yaw rate a car's steering would give at speed v
    function stick(dt, inp) {
      let st = inp.steer || 0;
      if (car.arcade) { car.steerIn += Math.max(-5 * dt, Math.min(5 * dt, st - car.steerIn)); st = car.steerIn; }
      return st;
    }
    // the drone: thrust, drag, a weak hold sideways; the yaw rate eases to what the stick asks
    function stepHover(dt, inp) {
      const c = Math.cos(car.h), s = Math.sin(car.h);
      let vx = car.vx * c + car.vz * s, vz = -car.vx * s + car.vz * c;
      const v = Math.hypot(vx, vz), st = stick(dt, inp);
      car.steer = st * 0.4;
      const want = st * tune.steer / (1 + v / 30);
      car.yaw += (want - car.yaw) * (1 - Math.exp(-5 * dt));
      if (vx < (car.arcade ? 0.95 : 0.5) && (inp.brake || 0) > 0.5 && (inp.throttle || 0) < 0.1) car.reverse = true;
      if ((inp.throttle || 0) > 0.1 || vx > 1) car.reverse = false;
      const thr = car.reverse ? (inp.brake || 0) : (inp.throttle || 0), brk = car.reverse ? 0 : (inp.brake || 0);
      car.throttle = thr; car.brake = brk; car.handbrake = inp.handbrake || 0;
      car.boosting = !!inp.boost && !car.reverse;
      const power = tune.power * (car.boosting ? BOOST : 1);
      let fx = thr * Math.min(m * G * tune.thrust, power / Math.max(4, Math.abs(vx))) * (car.reverse ? -0.5 : 1);
      if (brk > 0 && vx > 0.2) fx -= brk * m * G * 0.7;
      const drag = 0.5 * RHO * tune.cdA * v;
      const axL = fx / m - drag * vx / m, azL = -drag * vz / m;
      vx += axL * dt; vz += azL * dt;
      vz *= Math.exp(-tune.slide * dt);
      car.vx = vx * c - vz * s; car.vz = vx * s + vz * c;
      car.x += car.vx * dt; car.z += car.vz * dt;
      car.h += car.yaw * dt;
      car.odometer += v * dt;
      const k = 1 - Math.exp(-dt / 0.08);
      car.ax += (axL - car.ax) * k; car.ay += (car.yaw * vx - car.ay) * k;
      // tilt into the motion (drawn): nose down speeding up, banked into the turn
      car.pitch += (Math.max(-0.3, Math.min(0.3, -car.ax * 0.035)) - car.pitch) * k;
      car.roll += (Math.max(-0.35, Math.min(0.35, car.ay * 0.03)) - car.roll) * k;
      car.sideSlip = v > 2 ? Math.atan2(vz, Math.abs(vx)) : 0;
      car.drift = v > 10 ? Math.min(1, Math.abs(car.sideSlip) / 0.5) : 0;
      // the hop: the handbrake, then a pause
      car.hopCool = Math.max(0, car.hopCool - dt); car.hopT = Math.max(0, car.hopT - dt);
      if (car.handbrake > 0.5 && car.hopCool === 0) { car.hopT = 0.9; car.hopCool = 1.2; }
      for (const w of W) w.spin += (40 + 30 * thr) * dt;   // the rotors
      car.gear = 1; car.rpm = Math.min(tune.redline, 3000 + 6000 * thr);
    }
    // the tank: governed, high grip sideways, turns on the spot; the tracks' speeds for drawing
    function stepTracked(dt, inp) {
      const c = Math.cos(car.h), s = Math.sin(car.h);
      let vx = car.vx * c + car.vz * s, vz = -car.vx * s + car.vz * c;
      const v = Math.hypot(vx, vz), st = stick(dt, inp);
      car.steer = st * 0.3;
      if (vx < (car.arcade ? 0.95 : 0.5) && (inp.brake || 0) > 0.5 && (inp.throttle || 0) < 0.1) car.reverse = true;
      if ((inp.throttle || 0) > 0.1 || vx > 1) car.reverse = false;
      const thr = car.reverse ? (inp.brake || 0) : (inp.throttle || 0), brk = car.reverse ? 0 : (inp.brake || 0);
      car.throttle = thr; car.brake = brk; car.handbrake = inp.handbrake || 0;
      car.boosting = !!inp.boost && !car.reverse;
      const want = st * tune.steer * (1 - 0.5 * Math.min(1, Math.abs(vx) / 20)) * (vx < -0.5 ? -1 : 1);
      if (!car.air) car.yaw += (want - car.yaw) * (1 - Math.exp(-4 * dt));
      const vmax = car.boosting ? tune.vmaxBoost : tune.vmax;
      let fx = thr * Math.min(m * G * 0.35, tune.power / Math.max(2, Math.abs(vx)));
      if (car.reverse) fx = vx < -4.2 ? 0 : -fx * 0.6;
      else if (vx > vmax) fx = 0;
      const sg = vx > 0.05 ? 1 : vx < -0.05 ? -1 : 0;
      fx -= sg * (brk * m * G * 0.6 + 0.05 * m * G);
      const drag = 0.5 * RHO * tune.cdA * v;
      const axL = car.air ? 0 : fx / m - drag * vx / m;
      const vx0 = vx;
      vx += axL * dt;
      if (sg && Math.sign(vx) !== sg && !(thr > 0)) vx = 0;   // brakes and rolling stop it, not reverse it
      if (!car.air) { const cut = Math.min(Math.abs(vz), tune.grip * G * dt); vz -= Math.sign(vz) * cut; }
      car.vx = vx * c - vz * s; car.vz = vx * s + vz * c;
      car.x += car.vx * dt; car.z += car.vz * dt;
      car.h += car.yaw * dt;
      car.odometer += v * dt;
      const k = 1 - Math.exp(-dt / 0.08);
      car.ax += ((vx - vx0) / dt - car.ax) * k; car.ay += (car.yaw * vx - car.ay) * k;
      const pt = -car.ax * 0.003, rt = car.ay * 0.002;
      car.pv += ((pt - car.pitch) * 60 - car.pv * 10) * dt; car.pitch += car.pv * dt;
      car.rv += ((rt - car.roll) * 60 - car.rv * 10) * dt; car.roll += car.rv * dt;
      car.sideSlip = 0; car.drift = 0;
      car.trackL = vx + car.yaw * car.track / 2; car.trackR = vx - car.yaw * car.track / 2;
      for (const w of W) w.spin += (w.z < 0 ? car.trackL : car.trackR) / R * dt;
      car.gear = 1; car.rpm = Math.min(tune.redline, 700 + 1900 * Math.max(thr, Math.abs(vx) / vmax));
    }

    // an impulse J (N s, world) at world point (px, pz); a hard one ends a drift
    function applyImpulse(px, pz, Jx, Jz) {
      car.vx += Jx / m; car.vz += Jz / m;
      const rx = px - car.x, rz = pz - car.z;
      car.yaw += (rx * Jz - rz * Jx) / Izz;
      if (car.mode === 'drift' && Math.hypot(Jx, Jz) > 1.5 * m) car.mode = 'grip';
    }
    return car;
  }

  /* a car's performance, measured by driving it on an empty, level road (the car-select screen
   * shows these, tools/race-check.js checks them): { t100 (0-100 km/h, s), top and topBoost (km/h,
   * after a minute flat out), stop100 (100-0 km/h, m), lateralG (steady cornering, g), powerKW,
   * massKg, drive ('AWD' | 'RWD' | 'FWD'), gears } */
  function measure(spec) {
    const DT = 1 / 240;
    const run = (speed, n, inp) => { const car = create(spec); car.place(0, 0, 0, speed); for (let i = 0; i < n; i++) car.step(DT, typeof inp === 'function' ? inp(car, i) : inp); return car; };
    let t100 = -1;
    { const car = create(spec); car.place(0, 0, 0, 0); for (let i = 0; i < 240 * 20 && t100 < 0; i++) { car.step(DT, { throttle: 1 }); if (car.forward >= 100 / 3.6) t100 = i / 240; } }
    const top = run(0, 240 * 60, { throttle: 1 }).forward * 3.6;
    const topBoost = run(0, 240 * 60, { throttle: 1, boost: true }).forward * 3.6;
    let stop100 = 0;
    { const car = create(spec); car.place(0, 0, 0, 100 / 3.6); while (car.forward > 0.1) { car.step(DT, { brake: 1 }); stop100 += car.forward * DT; } }
    let ay = 0;
    run(25, 240 * 6, (car, i) => { if (i > 240 * 4) ay = Math.max(ay, Math.abs(car.ay)); return { steer: 0.4, throttle: car.forward < 25 ? 0.6 : 0.05 }; });
    const tune = spec.tune || TUNE[spec.key] || TUNE.lexus;
    const drive = spec.rig === 'hover' ? 'thrust' : spec.rig === 'tracked' ? 'tracked' : tune.drive[0] > 0 && tune.drive[1] > 0 ? 'AWD' : tune.drive[1] > 0 ? 'RWD' : 'FWD';
    return { t100, top, topBoost, stop100, lateralG: ay / G, powerKW: tune.power / 1000, massKg: spec.massKg, drive, gears: tune.gears.length };
  }

  return { create, measure, TUNE, BOOST, G };
})();
if (typeof module === 'object' && module.exports) module.exports = RaceCar;
