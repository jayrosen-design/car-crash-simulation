/* The Race mode's smoke and fire: dark smoke pouring out of a crashed car's engine bay from the first
 * impact, and after a hard one (or a takedown) flames there too, with embers and a flickering light; a
 * cloud of dust where it hit; smoke off sliding tyres, dust off the kerbs, flames from the exhaust under
 * boost. Drawn with js/fire.js's puffs and sprites (layer 2, the flames also on the glow layer): one
 * fixed pool and two draw calls for all of it.
 *
 * create(scene, { look, sparks, sun }) -> {   look: the time of day (the dust and smoke are lit to match);
 *                                         sparks: the FX.Particles the embers go to
 *   emit({ pos, fire, size }): a source that follows pos() (a function giving [x, y, z] in the world
 *     each frame, or null once there's nothing to follow); fire: flames too; size: the car's scale (1);
 *   burst(x, y, z, size): dust and smoke thrown out at an impact;
 *   puff(kind, x, y, z, vx, vy, vz, size, life, shade, alpha, heat): one puff (CrashFire.puffs' add);
 *   stop(): no more smoke from any source (what's in the air drifts away and fades);
 *   clear(): everything gone at once;
 *   update(dt): dt in game seconds (slow motion slows the smoke too);
 *   detail: how much of it to make (0 to 1), less for slower graphics }
 */
const RaceSmoke = (() => {
  'use strict';
  const TINT = { day: [1, 0.98, 0.95], dusk: [0.72, 0.62, 0.66], night: [0.4, 0.42, 0.5] };
  function create(scene, opts = {}) {
    const T = THREE, { SMOKE, DUST, FLAME } = CrashFire, R = Math.random;
    const smoke = CrashFire.sprites(scene, 1400, false, CrashFire.puffTexture('smoke'), 5, 0.4, { sun: opts.sun });
    const flames = CrashFire.sprites(scene, 700, true, CrashFire.puffTexture('flame'), 7, 0.35);
    const pool = CrashFire.puffs(1400, TINT[opts.look] || TINT.day), sparks = opts.sparks;
    const light = new T.PointLight(0xff7a2e, 0, 14, 2);
    light.castShadow = false;
    scene.add(light);
    const src = [];
    let clock = 0, glow = 0;
    const api = {
      detail: 1, puff: pool.add,
      emit(o) { const e = Object.assign({ t: 0, acc: 0, accF: 0, size: 1 }, o); src.push(e); return e; },
      // thrown out low and fast all round, a darker puff rising in the middle
      burst(x, y, z, size = 1) {
        for (let i = Math.round(26 * size * api.detail); i > 0; i--) {
          const a = R() * 6.283, v = (1.5 + 5 * R()) * size;
          pool.add(DUST, x + (R() - 0.5) * 0.8, y + R() * 0.4, z + (R() - 0.5) * 0.8, Math.cos(a) * v, 0.5 + 2 * R(), Math.sin(a) * v, (0.5 + 0.7 * R()) * size, 1.3 + 1.4 * R(), 0.5 + 0.14 * R(), 0.42);
        }
        for (let i = Math.round(6 * size * api.detail); i > 0; i--) pool.add(SMOKE, x + (R() - 0.5), y + 0.3, z + (R() - 0.5), (R() - 0.5) * 1.5, 1.2 + R(), (R() - 0.5) * 1.5, (0.6 + 0.4 * R()) * size, 2 + R(), 0.22, 0.4);
      },
      stop() { for (const e of src) e.dead = true; },
      clear() { src.length = 0; pool.clear(); smoke.hide(); flames.hide(); light.intensity = glow = 0; },
      update,
      get active() { return src.length > 0 || pool.n > 0; },
    };
    function update(dt) {
      clock += dt;
      let lx = 0, ly = 0, lz = 0, lw = 0;
      for (let i = src.length - 1; i >= 0; i--) {
        const e = src[i], p = e.dead ? null : e.pos();
        if (!p) { src.splice(i, 1); continue; }
        e.t += dt;
        // smoke: thick at once, a column that keeps pouring; flames from 0.15 s, growing. The smoke off
        // a fire is black, and glows from inside where it leaves the flames
        const sz = e.size, fire = e.fire && e.t > 0.15;
        e.acc += dt * 30 * Math.min(1, e.t / 0.4) * api.detail;
        while (e.acc >= 1) {
          e.acc -= 1;
          pool.add(SMOKE, p[0] + (R() - 0.5) * 0.6 * sz, p[1] + (fire ? 0.5 : 0.2) + R() * 0.2, p[2] + (R() - 0.5) * 0.6 * sz, (R() - 0.5) * 0.9, 1.1 + 0.9 * R(), (R() - 0.5) * 0.9,
            (0.5 + 0.4 * R()) * sz, 3 + 1.8 * R(), fire ? 0.07 + 0.06 * R() : 0.26 + 0.14 * R(), fire ? 0.75 : 0.5, fire ? 0.5 : 0);
        }
        if (!fire) continue;
        const grow = Math.min(1, (e.t - 0.15) / 0.8);
        e.accF += dt * 80 * (0.4 + 0.6 * grow) * api.detail;
        while (e.accF >= 1) {
          e.accF -= 1;
          const a = R() * 6.283, rad = Math.sqrt(R()) * 0.45 * sz;
          pool.add(FLAME, p[0] + Math.cos(a) * rad, p[1] + R() * 0.1, p[2] + Math.sin(a) * rad, 0, 1.2 + 1.1 * R(), 0, (0.4 + 0.5 * R()) * (0.6 + 0.4 * grow) * sz, 0.4 + 0.4 * R(), 0, 0.7);
          if (sparks && R() < 0.06) sparks.jet(p[0], p[1] + 0.3, p[2], 1, 'ember', 0.6, 2.5, 0.3, 1.2);
        }
        const w = 0.3 + 0.7 * grow;
        lx += p[0] * w; ly += (p[1] + 0.5) * w; lz += p[2] * w; lw += w;
      }
      smoke.begin(); flames.begin();
      pool.step(dt, smoke, flames);
      smoke.end(); flames.end();
      if (lw > 0) light.position.set(lx / lw, ly / lw, lz / lw);
      glow += (Math.min(1.6, lw) - glow) * (1 - Math.exp(-dt * 6));
      light.intensity = glow > 0.01 ? 15 * glow * (0.8 + 0.12 * Math.sin(clock * 17.3) + 0.08 * Math.sin(clock * 31.7 + 1.3)) : 0;
    }
    return api;
  }
  return { create };
})();
