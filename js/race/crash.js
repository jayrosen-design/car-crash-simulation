/* The Race game's crashes: the full crash solver (js/physics.js), started from the cars' state at the
 * moment of impact and run in the background while the crash camera plays it back.
 *
 * The solver runs in a Web Worker built from the physics scripts' own text (a blob, so it also
 * works from a file opened from disk). Every slice it posts what it has recorded since the last
 * one: frames (node positions, plastic strain, body poses, cabin axes), parts that came off,
 * events, and glass as it breaks (scanGlass). The camera plays these back no faster than they
 * arrive. When the run ends it posts the final result (pulse, metrics, the full glass list) for the
 * replay. Without a worker, the same runs on the main thread a few milliseconds per frame.
 *
 * On the GPU (cfg.solver 'gpu', after useGPU(a device from CrashGPU.init())): the lattice steps run on
 * the graphics card (WebGPU compute, gpu-lattice.js) from the page, and the frames come back as they
 * are done. If the GPU can't take a crash, it runs on the CPU as usual.
 *
 * start(cfg): cfg = { units: [{ key, massKg, pose, velocity, yawRate, (in the air: lift, vy, pitch, roll) }], world: { boxes, cyls },
 *   duration, damage } (unitOf and groundAround make the units and the world's ground) -> a crash: { F (frames so far), debris, glass, events, T0, t, done, result,
 *   unitView(u) }. No race logic here: the Destruction mode can use it as it is.
 */
const RaceCrash = (() => {
  'use strict';
  // the worker's scripts: the garage list, every road car this page loaded, then the solver
  const SOURCES = () => ['js/garage.js', ...CrashGarage.latticeKeys.filter((k) => (self.CAR_PHYS || {})[k]).map((k) => `models/${k}.phys.js`), 'js/occupant.js', 'js/vehicles.js', 'js/physics.js'];
  let workerUrl = null, spare = null, mode = 'none', gpuDev = null;
  // the GPU device for crashes asked for on the GPU (null: none)
  function useGPU(g) { gpuDev = g || null; }

  // a script's text: inline in the single-file build (it starts with a comment naming it), else fetched
  async function sourceOf(path) {
    for (const s of document.scripts) if (!s.src && s.textContent.startsWith(`/* ${path} */`)) return s.textContent;
    const r = await fetch(path);
    if (!r.ok) throw new Error(`could not read ${path}`);
    return r.text();
  }
  // build the worker once at load and keep one warm, so a crash starts without parsing the scripts
  async function prepare() {
    if (new URLSearchParams(location.search).get('worker') === '0') { mode = 'main'; return mode; }   // test hook: the fallback
    try {
      const texts = await Promise.all(SOURCES().map(sourceOf));
      const body = texts.join('\n;\n') + '\n;(' + workerMain.toString() + ')();';
      workerUrl = URL.createObjectURL(new Blob([body], { type: 'text/javascript' }));
      spare = warm();
      mode = 'worker';
    } catch (e) {
      mode = 'main';   // e.g. a file opened from disk in the development page: run on the main thread
    }
    return mode;
  }

  // a worker that can't start (a script it can't load or run) is noticed before it is needed
  function warm() { const w = new Worker(workerUrl); w.onerror = (e) => { e.preventDefault(); w.failed = true; }; return w; }

  // ---------------------------------------------------------------- the ground
  // The ground round a crash at (x, z) of cars moving at (vx, vz), for cfg.world.ground (physics.js
  // groundHeight): heights above y0, over 80 m square and further along the way they are going. null
  // where it is level at y0 all round.
  function groundAround(level, x, z, vx, vz, y0) {
    const step = 0.5, N = 161, x0 = x + 0.5 * vx - step * (N - 1) / 2, z0 = z + 0.5 * vz - step * (N - 1) / 2, h = new Float32Array(N * N), g = {};
    let level0 = true;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const d = level.groundAt(x0 + i * step, z0 + j * step, g).h - y0;
      if (Math.abs(d) > 0.002) { h[j * N + i] = d; level0 = false; }
    }
    return level0 ? null : { x0, z0, step, nx: N, nz: N, h };
  }
  // a car (vehicle.js) as a unit of the crash: on a slope, or in the air (off a ramp or a crest), with
  // its height over y0, its vertical speed and its attitude
  function unitOf(c, y0, ground) {
    const u = { key: c.key, massKg: c.m, pose: c.pose, velocity: c.originVelocity(), yawRate: c.yaw };
    let slope = false, vy = c.vy;
    if (ground) {
      const at = (x, z) => CrashPhysics.groundHeight(ground, x, z), gx = at(c.x + 0.5, c.z) - at(c.x - 0.5, c.z), gz = at(c.x, c.z + 0.5) - at(c.x, c.z - 0.5);
      slope = Math.hypot(gx, gz) > 0.002;
      if (slope && !c.air) vy = gx * c.vx + gz * c.vz;
    }
    if (slope && !c.air) Object.assign(u, { lift: c.y - y0, vy, pitch: c.gPitch, roll: c.gRoll });   // (its wheels on the ground, not the body's lean)
    else if (c.air || c.y - y0 > 0.05) Object.assign(u, { lift: c.y - y0, vy, pitch: c.pitch + c.gPitch, roll: c.roll + c.gRoll });
    return u;
  }

  // ---------------------------------------------------------------- inside the worker
  function workerMain() {
    let sim = null, sent = 0, sentDebris = 0, sentEvents = 0, stop = false;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => loop();
    self.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'run') {
        const V = self.CrashVehicles;
        sim = self.CrashPhysics.createImpactSim({ barrier: 'world', world: m.cfg.world, duration: m.cfg.duration, minDuration: m.cfg.minDuration || 0.3,
          vehicles: m.cfg.units.map(u => ({ vehicle: V.get(u.key), massKg: u.massKg, stiffness: 'standard', damage: m.cfg.damage || 'realistic', pose: u.pose, velocity: u.velocity, yawRate: u.yawRate, lift: u.lift, vy: u.vy, pitch: u.pitch, roll: u.roll })) });
        sent = sentDebris = sentEvents = 0; stop = false;
        ch.port2.postMessage(0);
      } else if (m.type === 'stop') stop = true;
    };
    function loop() {
      if (!sim) return;
      if (!stop && !sim.done) sim.advance(10);
      const finished = stop || sim.done;
      flush(finished);
      if (!finished) { ch.port2.postMessage(0); return; }
      const r = sim.finalize();
      // the final result without what the page already has (frames) or can't use (lattices, specs)
      self.postMessage({ type: 'done', result: { T0: r.T0, tEnd: r.tEnd, contact: r.contact, glass: r.glass, events: r.events, bursts: r.bursts, metrics: r.metrics, pulse: r.pulse, world: r.world, barrier: r.barrier,
        units: r.units.map(u => ({ key: u.key, off: u.off, n: u.n, massKg: u.massKg, metrics: u.metrics, pulse: u.pulse, crush: u.crush })) } });
      sim = null;
    }
    function flush(final) {
      const F = sim.frames, n = F.t.length, frames = [];
      for (let k = sent; k < n; k++) frames.push({ t: F.t[k], pos: F.pos[k], strain: F.strain[k], bricks: F.bricks[k], axes: F.axes[k], unitAxes: F.unitAxes ? F.unitAxes.map(a => a[k]) : null, energy: F.energy[k] });
      sent = n;
      const debris = sim.debris.slice(sentDebris); sentDebris = sim.debris.length;
      const events = sim.events.slice(sentEvents); sentEvents = sim.events.length;
      const g = sim.scanGlass(final);
      self.postMessage({ type: 'frames', t: sim.t, T0: sim.T0, frames, debris, events, glass: g.glass, glassEvents: g.events });
    }
  }

  // ---------------------------------------------------------------- on the page
  function start(cfg) {
    const nU = cfg.units.length;
    const crash = {
      cfg, mode, t: 0, T0: -1, done: false, result: null, started: performance.now(), firstFrameMs: -1,
      F: { t: [], pos: [], strain: [], bricks: [], axes: [], energy: [], unitAxes: cfg.units.map(() => []) },
      debris: [], glass: [], events: [],
      offs: null,                // node offsets of the units in the joined lattice
      views: [],                 // per unit: frames, debris and glass of that car (see unitView)
      stop() { if (worker) worker.postMessage({ type: 'stop' }); else if (sim) { if (crash.mode === 'gpu') sim.cancel(); crash.done = true; } },
      // advance the main-thread fallback (call every frame); a no-op with the worker
      tick(budgetMs) { if (sim && !crash.done) { sim.advance(budgetMs); take(); } },
      unitView,
    };
    // node counts per unit, for slicing the joined frames
    const counts = cfg.units.map(u => CrashPhysics.buildCar(u.massKg, 'standard', CrashVehicles.get(u.key)).n);
    crash.offs = counts.map((_, i) => counts.slice(0, i).reduce((a, b) => a + b, 0));
    function receive(m) {
      if (m.type === 'frames') {
        const F = crash.F;
        for (const f of m.frames) {
          F.t.push(f.t); F.pos.push(f.pos); F.strain.push(f.strain); F.bricks.push(f.bricks); F.axes.push(f.axes); F.energy.push(f.energy);
          for (let u = 0; u < nU; u++) F.unitAxes[u].push(f.unitAxes ? f.unitAxes[u] : f.axes);
        }
        if (m.frames.length && crash.firstFrameMs < 0) crash.firstFrameMs = performance.now() - crash.started;
        crash.debris.push(...m.debris); crash.events.push(...m.events, ...m.glassEvents); crash.glass.push(...m.glass);
        crash.t = m.t; crash.T0 = m.T0;
        for (const v of crash.views) grow(v);
      } else if (m.type === 'done') {
        crash.result = m.result; crash.done = true;
        if (worker) { worker.onmessage = null; worker.terminate(); }
      }
    }
    // the GPU if asked for and it can take this crash; else the worker (a warm one if there is one),
    // else the main thread
    let worker = null, sim = null, mSent = 0, mDebris = 0, mEvents = 0, since = -1;
    const onPage = (gpu) => CrashPhysics.createImpactSim({ barrier: 'world', world: cfg.world, duration: cfg.duration, minDuration: cfg.minDuration || 0.3, gpu,
      vehicles: cfg.units.map(u => ({ vehicle: CrashVehicles.get(u.key), massKg: u.massKg, stiffness: 'standard', damage: cfg.damage || 'realistic', pose: u.pose, velocity: u.velocity, yawRate: u.yawRate, lift: u.lift, vy: u.vy, pitch: u.pitch, roll: u.roll })) });
    // the worker or the GPU stopped: the page solves the crash from the start, and adds what is after
    // the last frame that came through
    function fallBack(why) {
      console.warn('the crash solver stopped, solving on the page:', why);
      if (worker) { worker.terminate(); worker = null; }
      const F = crash.F;
      sim = onPage(null); crash.mode = 'main';
      mSent = F.t.length; mDebris = crash.debris.length; mEvents = 0; since = mSent ? F.t[mSent - 1] : -1;
    }
    if (cfg.solver === 'gpu' && gpuDev) {
      const s = onPage(gpuDev);
      if (s.gpu) { sim = s; crash.mode = 'gpu'; }
      else crash.gpuFallback = s.gpuFallback;
    }
    if (mode === 'worker' && spare.failed) mode = 'main';
    if (sim) { /* on the GPU */ }
    else if (mode === 'worker') {
      worker = spare;
      spare = warm();   // the next one
      worker.onmessage = (e) => receive(e.data);
      worker.onerror = (e) => { e.preventDefault(); if (!crash.done) fallBack(e.message); };
      worker.postMessage({ type: 'run', cfg });
    } else { sim = onPage(null); crash.mode = 'main'; }
    function take() {
      if (sim.done && sim.error && crash.mode === 'gpu') { fallBack(sim.error.message); return; }
      if (sim.frames.t.length < mSent && !sim.done) return;   // (catching up)
      const F = sim.frames, frames = [];
      for (let k = mSent; k < F.t.length; k++) frames.push({ t: F.t[k], pos: F.pos[k], strain: F.strain[k], bricks: F.bricks[k], axes: F.axes[k], unitAxes: F.unitAxes ? F.unitAxes.map(a => a[k]) : null, energy: F.energy[k] });
      mSent = F.t.length;
      const debris = sim.debris.slice(mDebris); mDebris = sim.debris.length;
      const events = sim.events.slice(mEvents).filter(e => e.t > since); mEvents = sim.events.length;
      const g = sim.scanGlass(sim.done), fresh = g.glass.map(p => !crash.glass.some(q => q.unit === p.unit && q.name === p.name));
      receive({ type: 'frames', t: sim.t, T0: sim.T0, frames, debris, events, glass: g.glass.filter((p, i) => fresh[i]), glassEvents: g.events.filter((e, i) => fresh[i]) });
      if (sim.done) { const r = sim.finalize(); receive({ type: 'done', result: r }); sim = null; }
    }

    // One car's share of the crash, in the shape carmodel.js takes (a result): its own node
    // positions, strain and cabin axes in every frame, its debris (with its lattice slice) and glass.
    // The arrays grow as frames arrive.
    function unitView(u) {
      if (crash.views[u]) return crash.views[u];
      const v = { u, off: crash.offs[u], n: counts[u], barrier: 'world', ground: (cfg.world && cfg.world.ground) || null, frames: { t: crash.F.t, pos: [], strain: [], bricks: crash.F.bricks, axes: crash.F.unitAxes[u] }, debris: [], glass: [], nd: 0, ng: 0 };
      crash.views[u] = v;
      grow(v);
      return v;
    }
    function grow(v) {
      const F = crash.F, V = v.frames, o = v.off, n = v.n;
      while (V.pos.length < F.pos.length) {
        const k = V.pos.length;
        V.pos.push(nU > 1 ? F.pos[k].subarray(3 * o, 3 * (o + n)) : F.pos[k]);
        V.strain.push(nU > 1 ? F.strain[k].subarray(o, o + n) : F.strain[k]);
      }
      for (; v.nd < crash.debris.length; v.nd++) { const d = crash.debris[v.nd]; if (d.unit === v.u) v.debris.push(nU > 1 ? Object.assign({}, d, { X: d.X ? d.X.subarray(3 * o, 3 * (o + n)) : d.X }) : d); }
      for (; v.ng < crash.glass.length; v.ng++) { const g = crash.glass[v.ng]; if (g.unit === v.u) v.glass.push(g); }
    }
    return crash;
  }

  // A game page's choice of crash physics, 'cpu' or 'gpu': ?solver=cpu|gpu, else the last choice in
  // this browser. button (optional) switches it and shows it. The GPU is set up when it's chosen; if
  // this browser can't (no WebGPU), the button says so and crashes run on the CPU.
  function solverChoice(button) {
    const q = new URLSearchParams(location.search).get('solver');
    let want = q === 'gpu' || q === 'cpu' ? q : (() => { try { return localStorage.getItem('crash-solver') === 'gpu' ? 'gpu' : 'cpu'; } catch (e) { return 'cpu'; } })();
    let status = 'off', reason = '';
    const label = () => {
      if (!button) return;
      button.innerHTML = want !== 'gpu' ? 'Crash physics: <b>CPU</b>' : status === 'ready' ? 'Crash physics: <b>WebGPU</b>' : status === 'failed' ? 'WebGPU unavailable: <b>CPU</b>' : 'Crash physics: <b>WebGPU</b>…';
      button.title = want !== 'gpu' ? 'The crash solver runs on the CPU, in the background. Click for WebGPU.'
        : status === 'failed' ? reason : 'The crash lattice is solved on the graphics card (WebGPU compute). Click for the CPU.';
      button.classList.toggle('on', want === 'gpu' && status === 'ready');
    };
    async function arm() {
      if (want === 'gpu' && status !== 'ready') {
        if (!window.CrashGPU) { status = 'failed'; reason = 'the WebGPU solver is not loaded'; }
        else {
          status = 'starting'; label();
          try {
            const g = await CrashGPU.init();
            useGPU(g); status = 'ready';
            g.device.lost.then(() => { useGPU(null); status = 'failed'; reason = 'The graphics card was reset. Click for the CPU, then again to try WebGPU.'; label(); });
          } catch (e) { status = 'failed'; reason = e.message; useGPU(null); }
        }
      }
      label();
    }
    if (button) button.addEventListener('click', () => { button.blur(); want = want === 'gpu' ? 'cpu' : 'gpu'; if (want === 'cpu') status = status === 'ready' ? 'ready' : 'off'; try { localStorage.setItem('crash-solver', want); } catch (e) { /* not kept */ } arm(); });
    arm();
    return { get solver() { return want === 'gpu' && status === 'ready' ? 'gpu' : 'cpu'; }, get status() { return status; } };
  }

  return { prepare, start, groundAround, unitOf, useGPU, solverChoice, get mode() { return mode; }, get gpu() { return gpuDev; } };
})();
if (typeof module === 'object' && module.exports) module.exports = RaceCrash;
