/* The simulator's and the crash labs' crashes, computed in the background: a drop-in for
 * CrashPhysics.createImpactSim that solves in a Web Worker, so the page keeps drawing at full rate.
 *
 * The worker is built from the physics scripts' own text (a blob, so it also works in the single-file
 * build opened from disk), and runs the same code on the same input: the result is the same to the
 * bit. While it runs it posts where the car is now; at the end, the whole result. The page sets up
 * the same run too, and solves it itself, a slice per frame, when there is no worker (index.html
 * opened from disk, or ?worker=0) or the worker fails. With cfg.gpu the lattice is solved on the
 * graphics card, from the page (gpu-lattice.js).
 */
const CrashWorker = (() => {
  'use strict';
  const SOURCES = ['js/garage.js', 'models/lexus.phys.js', 'models/mustang.phys.js', 'js/occupant.js', 'js/vehicles.js', 'js/physics.js'];
  let url = null, spare = null;

  // a script's text: inline in the single-file build (it starts with a comment naming it), else fetched
  async function sourceOf(path) {
    for (const s of document.scripts) if (!s.src && s.textContent.startsWith(`/* ${path} */`)) return s.textContent;
    const r = await fetch(path);
    if (!r.ok) throw new Error(`could not read ${path}`);
    return r.text();
  }
  // once at load: build the worker and keep one warm, so a crash starts without parsing the scripts
  async function prepare() {
    if (new URLSearchParams(location.search).get('worker') === '0') return;
    try {
      const texts = await Promise.all(SOURCES.map(sourceOf));
      url = URL.createObjectURL(new Blob([texts.join('\n;\n') + '\n;(' + workerMain.toString() + ')();'], { type: 'text/javascript' }));
      spare = warm();
    } catch (e) { url = null; }   // e.g. index.html opened from disk: the page solves it
  }

  // a worker that can't start (a script it can't load or run) is noticed before it is needed
  function warm() { const w = new Worker(url); w.onerror = (e) => { e.preventDefault(); w.failed = true; }; return w; }

  // ---------------------------------------------------------------- inside the worker
  function workerMain() {
    self.onmessage = (e) => {
      const V = self.CrashVehicles, cfg = e.data, own = (c) => { if (c.vehicle) c.vehicle = c.vehicle === V.MDB.key ? V.MDB : V.get(c.vehicle); };
      for (const k in cfg.phys) V.add(k, cfg.phys[k]);   // the garage cars it doesn't know
      own(cfg); (cfg.vehicles || []).forEach(own);
      const sim = self.CrashPhysics.createImpactSim(cfg), p = [0, 0, 0], q = [0, 0, 0, 0];
      while (!sim.done) {
        sim.advance(16);
        const bricks = new Float32Array(7 * sim.nb);
        for (let b = 0; b < sim.nb; b++) { sim.brickPose(b, p, q); bricks.set(p, 7 * b); bricks.set(q, 7 * b + 3); }
        self.postMessage({ t: sim.t, T0: sim.T0, progress: sim.progress(), X: sim.X, frames: sim.units.map(U => U.frame), bricks });
      }
      const r = sim.finalize(), buffers = new Set();
      for (const list of [r.frames.pos, r.frames.strain, r.frames.bricks]) for (const a of list) if (a) buffers.add(a.buffer);
      self.postMessage({ result: r }, [...buffers]);
    };
  }

  // ---------------------------------------------------------------- on the page
  function createImpactSim(cfg) {
    let sim = CrashPhysics.createImpactSim(cfg);
    if (spare && spare.failed) url = null;
    if (sim.gpu || !url) return sim;
    const key = (c) => c.vehicle ? Object.assign({}, c, { vehicle: c.vehicle.key }) : c;
    let worker = spare || warm(), t = 0, T0 = -1, progress = 0, result = null, cancelled = false, bricks = null;
    spare = warm();   // the next one
    const end = () => { worker.terminate(); worker = null; };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.result) {
        result = m.result; end();
        result.units.forEach((U, u) => { U.spec = U.car.spec = sim.units[u].spec; });   // the page's own spec, not a copy
        if (result.solver.kind === 'cpu') result.solver.fallback = sim.gpuFallback;
        return;
      }
      ({ t, T0, progress, bricks } = m);
      sim.X.set(m.X);
      m.frames.forEach((f, u) => { for (const k in f) sim.units[u].frame[k].splice(0, 3, ...f[k]); });
    };
    worker.onerror = (e) => {   // (the page's own run starts afresh: this one's positions were the worker's)
      console.warn('the crash worker stopped, solving on the page:', e.message); e.preventDefault(); end();
      sim = CrashPhysics.createImpactSim(cfg);
      Object.assign(proxy, { car: sim.car, units: sim.units, X: sim.X, frame: sim.frame });
    };
    // the data of the garage's other cars, loaded since the worker was built
    const phys = {};
    for (const c of [cfg, ...(cfg.vehicles || [])]) { const k = c.vehicle && c.vehicle.key; if (k && (window.CAR_PHYS || {})[k] && !SOURCES.includes(`models/${k}.phys.js`)) phys[k] = CAR_PHYS[k]; }
    worker.postMessage(Object.assign({}, key(cfg), { gpu: null, phys }, cfg.vehicles ? { vehicles: cfg.vehicles.map(key) } : null));
    // as a sim, as far as the pages use one; if the worker fails, the page's own run takes over
    const own = () => !worker && !result;
    const proxy = {
      car: sim.car, units: sim.units, nb: sim.nb, X: sim.X, frame: sim.frame, gpu: null, error: null,
      get t() { return own() ? sim.t : t; }, get T0() { return own() ? sim.T0 : T0; },
      get done() { return cancelled || !!result || (own() && sim.done); },
      brickPose(b, pos, quat) {
        if (own() || !bricks) { sim.brickPose(b, pos, quat); return; }
        for (let i = 0; i < 3; i++) pos[i] = bricks[7 * b + i];
        for (let i = 0; i < 4; i++) quat[i] = bricks[7 * b + 3 + i];
      },
      advance(ms) { return own() ? sim.advance(ms) : result ? 1 : progress; },
      cancel() { cancelled = true; sim.cancel(); if (worker) end(); },
      finalize() { return cancelled ? null : result || sim.finalize(); },
    };
    return proxy;
  }

  return { prepare, createImpactSim, get ready() { return !!url; } };
})();
CrashWorker.prepare();
