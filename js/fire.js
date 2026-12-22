/* After the crash: steam and fire.
 *
 * assess(result, unit) decides from the recorded crash (no THREE; runs in Node too):
 *   steam  the front was crushed back to the radiator, so the hot coolant vents as steam;
 *   fire   the engine was driven back toward the firewall by ENGINE_BACK or more. That crushes the
 *          fuel rail, fuel and oil lines against the hot exhaust manifold at the back of the engine,
 *          the usual start of a crash fire in the engine bay.
 * Fuel-tank fires (mostly from rear impacts) are not modelled: no simulation here hits the rear.
 *
 * Effects(scene) draws flames, sooty smoke, embers, steam and a flickering firelight. Each particle
 * is a fixed function of the time since the replay ended (its birth time and random numbers come
 * from its index), so scrubbing back and replaying always shows the same fire.
 */
const CrashFire = (() => {
  'use strict';
  const ENGINE_BACK = 0.30;     // m the engine block moves back (cabin frame) before lines tear
  const RADIATOR = 0.25;        // m behind the front of the structure (or the engine's front, if nearer)
  const T_SMOKE = 0.3, T_FLAME = 1.2, T_FULL = 9;   // s after the crash: smoke, first flames, fully alight

  // ---------------------------------------------------------------- the rule
  function assess(res, u) {
    const U = res.units[u || 0], car = U.car, sp = U.spec, F = res.frames, AX = U.axes;
    if (sp.noEngine || !car.engine) return null;
    const off = res.units.length > 1 ? U.off : 0, rest = car.rest, cr = car.cabinRest, E = sp.engine;
    const front = [], eng = [];
    for (let a = 0; a < car.n; a++) {
      if (car.ghost[a]) continue;
      if (car.engine[a]) eng.push(a);
      if (car.ijk[3 * a] === sp.nx - 1 && Math.abs(rest[3 * a + 2]) <= E.zHalf + 1e-6 && rest[3 * a + 1] <= E.yMax) front.push(a);
    }
    if (!eng.length || !front.length) return null;
    // rearward displacement of node a in the cabin frame of frame f
    const back = (f, a) => {
      const X = F.pos[f], A = AX[f], b = 3 * (off + a);
      return rest[3 * a] - (cr[0] + (X[b] - A[0]) * A[3] + (X[b + 1] - A[1]) * A[4] + (X[b + 2] - A[2]) * A[5]);
    };
    const xMax = sp.xMin + sp.length, radiator = Math.min(RADIATOR, Math.max(0.08, xMax - 0.12 - (sp.xMin + E.u1)));
    let frontCrush = 0, engineBack = 0, tSteam = -1, tFire = -1;
    for (let f = 0; f < F.t.length; f++) {
      for (const a of front) frontCrush = Math.max(frontCrush, back(f, a));
      let s = 0;
      for (const a of eng) s += back(f, a);
      engineBack = Math.max(engineBack, s / eng.length);
      if (tSteam < 0 && frontCrush >= radiator) tSteam = F.t[f];
      if (tFire < 0 && engineBack >= ENGINE_BACK) tFire = F.t[f];
    }
    const steam = tSteam >= 0, fire = tFire >= 0;
    if (!steam && !fire) return { steam, fire, frontCrush, engineBack, radiator };
    // where: the engine block and the crushed front, world positions in frame k
    const mean = (f, list) => { const X = F.pos[f], p = [0, 0, 0]; for (const a of list) for (let d = 0; d < 3; d++) p[d] += X[3 * (off + a) + d] / list.length; return p; };
    function at(k) {
      const A = AX[k];
      return { engine: mean(k, eng), front: mean(k, front), f: [A[3], A[4], A[5]], u: [A[6], A[7], A[8]] };
    }
    return { steam, fire, frontCrush, engineBack, radiator, tSteam, tFire, at, unit: u || 0 };
  }

  // ---------------------------------------------------------------- the look
  // a seeded hash: the same particle always gets the same random numbers
  function rnd(i, k) { let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(k + 0x27d4eb2f, 0xc2b2ae35); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; return (h >>> 0) / 4294967296; }
  const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // A sheet of four ragged puffs (2 x 2), made of fractal noise: red and green, which way the surface
  // faces (so a light can shade it); blue, how dense it is (where fire is hottest); alpha, its shape.
  // 'flame': more broken up, with holes.
  const texCache = {};
  function puffTexture(kind) {
    if (texCache[kind]) return texCache[kind];
    const S = 128, W = 2 * S, flame = kind === 'flame', data = new Uint8Array(4 * W * W), h = new Float32Array(S * S);
    const hash = (x, y, k) => { let v = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(k, 1442695041); v = Math.imul(v ^ (v >>> 13), 1274126177); return ((v ^ (v >>> 16)) >>> 0) / 4294967296; };
    const vnoise = (x, y, k) => {
      const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, u = f * f * (3 - 2 * f), w = g * g * (3 - 2 * g);
      const a = hash(i, j, k), b = hash(i + 1, j, k), c = hash(i, j + 1, k), d = hash(i + 1, j + 1, k);
      return a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w;
    };
    for (let v = 0; v < 4; v++) {
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const px = (x + 0.5) / S * 2 - 1, py = (y + 0.5) / S * 2 - 1, r = Math.hypot(px, py), k = 10 * v + (flame ? 5 : 1);
        // billows: folded noise at three sizes, over a dome that falls to nothing at the edge
        let n = 0, amp = 0.55, fr = 2.3;
        for (let o = 0; o < 4; o++) { n += amp * (1 - Math.abs(2 * vnoise((px + 3) * fr, (py + 3) * fr, k + o) - 1)); amp *= 0.5; fr *= 2.1; }
        h[y * S + x] = Math.max(0, (1 - r * r) * (0.35 + 1.1 * n) - (flame ? 0.32 : 0.16) - 0.25 * r);
      }
      const ox = (v & 1) * S, oy = (v >> 1) * S;
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const at = (i, j) => h[Math.max(0, Math.min(S - 1, j)) * S + Math.max(0, Math.min(S - 1, i))];
        const d = at(x, y), px = (x + 0.5) / S * 2 - 1, py = (y + 0.5) / S * 2 - 1;
        const nx = px * 0.55 - (at(x + 2, y) - at(x - 2, y)) * 3, ny = py * 0.55 - (at(x, y + 2) - at(x, y - 2)) * 3, l = Math.max(1, Math.hypot(nx, ny));
        const o = 4 * ((oy + y) * W + ox + x);
        data[o] = 127.5 + 127.5 * nx / l; data[o + 1] = 127.5 + 127.5 * ny / l; data[o + 2] = 255 * Math.min(1, d * 1.5); data[o + 3] = 255 * smooth(0, flame ? 0.45 : 0.55, d);
      }
    }
    const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat);
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
    return (texCache[kind] = t);
  }

  const VERT = `
attribute vec3 iPos;
attribute vec4 iCol;
attribute vec4 iSize;   // size, turn, which puff of the sheet, heat
uniform vec3 sunDir;
varying vec2 vUv;
varying vec4 vCol;
varying vec4 vLit;      // the light's direction across the puff, and up; heat
void main() {
  vUv = (uv + vec2(mod(iSize.z, 2.0), floor(iSize.z * 0.5))) * 0.5; vCol = iCol;
  vec4 mv = modelViewMatrix * vec4(iPos, 1.0);
  float c = cos(iSize.y), s = sin(iSize.y);
  vec3 L = (viewMatrix * vec4(sunDir, 0.0)).xyz;
  vLit = vec4(c * L.x + s * L.y, c * L.y - s * L.x, L.z, iSize.w);
  mv.xy += vec2(c * position.x - s * position.y, s * position.x + c * position.y) * iSize.x;
  gl_Position = projectionMatrix * mv;
}`;
  // how hot gas glows: 0 dark red, 0.5 orange, 1 yellow-white (display values)
  const RAMP = 'vec3 ramp(float k) { return clamp(vec3(0.25 + 1.6 * k, 1.35 * k * k + 0.12 * k, 1.1 * k * k * k - 0.12), 0.0, 1.0); }';
  // smoke: shaded by the light, and glowing from inside while it's hot. It thins from its edges in
  const FRAG = `
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vCol;
varying vec4 vLit;
${RAMP}
void main() {
  vec4 t = texture2D(map, vUv);
  vec2 n = t.rg * 2.0 - 1.0;
  float lit = dot(vec3(n, sqrt(max(0.0, 1.0 - dot(n, n)))), vLit.xyz);
  vec3 c = vCol.rgb * (0.95 + 0.55 * lit);
  float k = vLit.w * (0.35 + 0.95 * t.b);
  c = mix(c, ramp(k), smoothstep(0.12, 0.5, k));
  gl_FragColor = vec4(c, vCol.a * t.a);   // colours are given in display (sRGB) values
}`;
  // flames: they add to what's behind them but cover part of it too, so many together reach the colour
  // of flame, not white (premultiplied: see `over` in sprites). Burning out from the edges in, hottest where they're densest
  const FRAG_FLAME = `
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vCol;
varying vec4 vLit;
void main() {
  vec4 t = texture2D(map, vUv);
  float edge = 0.45 * (1.0 - min(1.0, vCol.a * 1.6)), a = smoothstep(edge, edge + 0.5, t.a);
  a *= vCol.a;
  gl_FragColor = vec4(vCol.rgb * mix(vec3(0.95, 0.42, 0.2), vec3(1.1, 1.35, 1.4), t.b) * a, 0.95 * a);
}`;
  // what a glowing sprite adds to the glow layer (blurred into a bloom)
  const GLOW_FRAG = `
uniform sampler2D map;
uniform float glow;
varying vec2 vUv;
varying vec4 vCol;
varying vec4 vLit;
${RAMP}
void main() {
  vec4 t = texture2D(map, vUv);
  float a = vCol.a * t.a;
  gl_FragColor = vec4(HOT * a * glow, a);
}`;
  /* camera-facing quads, one instance per particle; drawn on layer 2 (effects), and with glow > 0
   * also on layer 3 (the glow layer). additive: flames (or a plain glow, with a texture of its own),
   * else smoke. add(x, y, z, size, turn, r, g, b, a, puff, heat): puff picks one of the texture's
   * four (0-3; the same one all its life), heat (smoke only, 0-1) how much it glows from inside.
   * opts.sun: the light's direction (default: from above); plain: tex is one picture, not a sheet */
  function sprites(scene, max, additive, tex, order, glow, opts = {}) {
    const T = THREE, geo = new T.InstancedBufferGeometry();
    const base = new T.PlaneGeometry(1, 1);
    geo.index = base.index; geo.setAttribute('position', base.attributes.position); geo.setAttribute('uv', base.attributes.uv);
    const pos = new Float32Array(3 * max), col = new Float32Array(4 * max), size = new Float32Array(4 * max);
    const attr = (name, a, n) => { const A = new T.InstancedBufferAttribute(a, n).setUsage(T.DynamicDrawUsage); geo.setAttribute(name, A); return A; };
    const A3 = attr('iPos', pos, 3), A4 = attr('iCol', col, 4), AS = attr('iSize', size, 4);
    geo.instanceCount = 0;
    const vert = opts.plain ? VERT.replace(/vUv = .*?;/, 'vUv = uv;') : VERT, frag = opts.plain ? 'uniform sampler2D map; varying vec2 vUv; varying vec4 vCol; void main() { gl_FragColor = vec4(vCol.rgb, vCol.a * texture2D(map, vUv).a); }' : additive ? FRAG_FLAME : FRAG;
    const uniforms = { map: { value: tex }, sunDir: { value: new T.Vector3(...(opts.sun || [0.25, 0.95, 0.2])).normalize() } };
    // colour already times its alpha, over what's behind it (the plain glows: added to it)
    const over = (add) => ({ transparent: true, depthWrite: false, blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: add ? T.OneFactor : T.OneMinusSrcAlphaFactor, blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneFactor });
    const mat = new T.ShaderMaterial(Object.assign({ vertexShader: vert, fragmentShader: frag, uniforms }, additive && !opts.plain ? over(false) : { transparent: true, depthWrite: false, blending: additive ? T.AdditiveBlending : T.NormalBlending }));
    const mesh = new T.Mesh(geo, mat);
    mesh.frustumCulled = false; mesh.renderOrder = order; mesh.layers.set(2);
    scene.add(mesh);
    let glowMesh = null;
    if (glow) {
      glowMesh = new T.Mesh(geo, new T.ShaderMaterial(Object.assign({ vertexShader: vert, fragmentShader: GLOW_FRAG.replace('HOT', additive ? 'vCol.rgb' : 'ramp(vLit.w * (0.35 + 0.95 * t.b)) * smoothstep(0.2, 0.7, vLit.w)'), uniforms: Object.assign({ glow: { value: glow } }, uniforms) }, over(opts.plain))));
      glowMesh.frustumCulled = false; glowMesh.renderOrder = order; glowMesh.layers.set(3);   // (cool smoke hides the fire behind it here too)
      scene.add(glowMesh);
    }
    let n = 0;
    const show = (on) => { mesh.visible = on; if (glowMesh) glowMesh.visible = on; };
    return {
      begin() { n = 0; },
      add(x, y, z, s, rot, r, g, b, a, puff = 0, heat = 0) {
        if (n >= max || a <= 0.002 || s <= 0) return;
        const i = 3 * n, j = 4 * n;
        pos[i] = x; pos[i + 1] = y; pos[i + 2] = z;
        size[j] = s; size[j + 1] = rot; size[j + 2] = puff; size[j + 3] = heat;
        col[j] = r; col[j + 1] = g; col[j + 2] = b; col[j + 3] = a; n++;
      },
      // (only what's drawn goes to the graphics card)
      end() {
        geo.instanceCount = n; show(n > 0);
        if (n) for (const A of [A3, A4, AS]) { A.clearUpdateRanges(); A.addUpdateRange(0, n * A.itemSize); A.needsUpdate = true; }
      },
      hide() { geo.instanceCount = 0; show(false); },
      dispose() { scene.remove(mesh); mat.dispose(); if (glowMesh) { scene.remove(glowMesh); glowMesh.material.dispose(); } geo.dispose(); },
    };
  }

  /* Smoke, dust and flames with a life of their own (the games): a fixed pool, nothing made per frame.
   * add(kind, x, y, z, vx, vy, vz, size, life, shade, alpha): kind SMOKE (rises, spreads downwind; heat:
   * it starts as fire), DUST (thrown up, slows, settles), TYRE (hangs low and thins) or FLAME;
   * shade: how light it is, 0 to 1. When it's full an old
   * one goes. step(dt, smoke, flames): moves them and adds them to those sprites. tint: the colour of the
   * light on smoke and dust */
  const SMOKE = 0, DUST = 1, TYRE = 2, FLAME = 3;
  function puffs(max, tint = [1, 1, 1]) {
    const F = 13, D = new Float32Array(F * max), K = new Uint8Array(max), V = new Uint8Array(max), wind = [0.6, 0.3];
    let n = 0, next = 0, serial = 0;
    function add(kind, x, y, z, vx, vy, vz, size, life, shade, alpha, heat) {
      let i = n;
      if (n < max) n++; else i = next = (next + 1) % max;
      const o = F * i;
      D[o] = x; D[o + 1] = y; D[o + 2] = z; D[o + 3] = vx; D[o + 4] = vy; D[o + 5] = vz; D[o + 6] = 0; D[o + 7] = life; D[o + 8] = size;
      D[o + 9] = Math.random() * 6.283; D[o + 10] = shade; D[o + 11] = alpha; D[o + 12] = heat || 0;
      K[i] = kind; V[i] = serial++ & 3;
    }
    function step(dt, smoke, flames) {
      for (let i = n - 1; i >= 0; i--) {
        let o = F * i;
        const age = (D[o + 6] += dt), life = D[o + 7];
        if (age >= life) {   // gone: the last one takes its place
          n--;
          if (i !== n) { D.copyWithin(o, F * n, F * (n + 1)); K[i] = K[n]; V[i] = V[n]; }
          continue;
        }
        const k = K[i], a = age / life, s = D[o + 8], turn = D[o + 9], g = D[o + 10], al = D[o + 11], ht = D[o + 12], drag = Math.exp(-dt * (k === DUST ? 2.6 : k === TYRE ? 1.9 : k === FLAME ? 0.4 : 0.8));
        D[o + 3] = wind[0] + (D[o + 3] - wind[0]) * drag; D[o + 5] = wind[1] + (D[o + 5] - wind[1]) * drag;
        D[o + 4] = k === DUST ? D[o + 4] * drag - 0.25 * dt : k === FLAME ? D[o + 4] : k === TYRE ? 0.25 + (D[o + 4] - 0.25) * drag : 0.75 + (D[o + 4] - 0.75) * (1 - dt * 0.4);
        D[o] += D[o + 3] * dt; D[o + 1] += D[o + 4] * dt; D[o + 2] += D[o + 5] * dt;
        const x = D[o], y = D[o + 1], z = D[o + 2], rot = turn + (turn - 3.14) * 0.12 * age;
        if (k === FLAME) {
          const cg = a < 0.2 ? 0.86 - a * 1.2 : 0.62 - 0.5 * a;
          flames.add(x, y, z, s * (a < 0.25 ? 0.6 + 1.6 * a : 1 - 0.55 * (a - 0.25)), rot, 1, Math.max(0.08, cg), Math.max(0, a < 0.15 ? 0.5 - a * 2.6 : 0.1 * (1 - a)), (a < 0.1 ? a / 0.1 : 1 - (a - 0.1) / 0.9) * al, V[i]);
          continue;
        }
        const inn = Math.min(1, a * (k === SMOKE ? 9 : 14)), out = 1 - a, grow = k === SMOKE ? 1 + a * 3.2 : k === TYRE ? 1 + 3.4 * Math.sqrt(a) : 1 + 2.4 * Math.sqrt(a);
        const hot = ht > 0 ? ht * Math.max(0, 1 - a * 3.5) : 0;
        smoke.add(x, y, z, s * grow, rot, g * tint[0], g * tint[1], g * tint[2] * (k === DUST ? 0.86 : 1), al * inn * (k === SMOKE ? Math.sqrt(out) : out), V[i], hot);
      }
    }
    return { add, step, clear() { n = 0; }, get n() { return n; } };
  }

  /* The wheels of a car being driven (race/vehicle.js; the games): a sliding tyre leaves rubber on the
   * road and smokes, more the harder and faster it slides. add: a puffs pool's; marks: FX.Marks, where
   * the car has ribbons id to id + 3; detail: 0 to 1 */
  function tyres(add, marks, c, id, dt, groundAt, detail) {
    if (c.kind !== 'car' && c.kind !== 'bike') return;
    const cs = Math.cos(c.h), sn = Math.sin(c.h), v = c.speed, bike = c.kind === 'bike', R = Math.random;
    for (let i = 0; i < 4; i++) {
      const w = c.wheels[i], skid = w.skid || 0;
      if (skid < 0.16 || v < 2.5 || c.air || (bike && (i & 1))) { marks.lift(id + i); continue; }
      const lz = bike ? 0 : w.z, x = c.x + cs * w.x - sn * lz, z = c.z + sn * w.x + cs * lz, y = groundAt(x, z).h;
      marks.lay(id + i, x, y + 0.012, z, 0.21, 0.3 + 0.6 * skid);
      if (R() < dt * 26 * skid * Math.min(1, v / 10) * detail)
        add(TYRE, x, y + 0.15, z, c.vx * 0.3 + R() - 0.5, 0.5 + 0.4 * R(), c.vz * 0.3 + R() - 0.5, 0.45 + 0.35 * R(), 1 + 1.1 * R(), 0.8 + 0.12 * R(), 0.1 + 0.24 * skid);
    }
  }
  // flames from a car's exhausts under boost, longest as it comes in
  function exhaust(add, c, S, dt, detail) {
    if (!c.boosting || S.rig) return;
    const cs = Math.cos(c.h), sn = Math.sin(c.h), back = S.xMin - c.cgX - 0.05, R = Math.random;
    for (let n = dt * 110 * detail; n > 0; n--) {
      if (n < 1 && R() > n) break;
      const l = (R() < 0.5 ? -1 : 1) * S.width * 0.3, out = 5 + 5 * R();
      add(FLAME, c.x + cs * back - sn * l, c.y + 0.32, c.z + sn * back + cs * l, c.vx - cs * out, 0.1, c.vz - sn * out, (0.27 + 0.15 * R()) * (1 + 0.8 * c.kick), 0.07 + 0.06 * R() + 0.06 * c.kick, 0, 0.9);
    }
  }

  function Effects(scene) {
    const T = THREE;
    const flameTex = puffTexture('flame'), smokeTex = puffTexture('smoke');
    const smoke = sprites(scene, 1400, false, smokeTex, 5), steamS = sprites(scene, 500, false, smokeTex, 6), flames = sprites(scene, 1600, true, flameTex, 7, 0.55), embers = sprites(scene, 300, true, flameTex, 8, 1);
    const light = new T.PointLight(0xff7a2e, 0, 14, 2);
    light.castShadow = false;
    scene.add(light);
    let list = [];   // [{ kind: 'fire' | 'steam', ...emitter geometry }]

    // haz: assess() results (with .at); k: the frame the cars rest in at the end
    function set(hazards, k) {
      list = [];
      for (const h of hazards || []) {
        if (!h || !(h.fire || h.steam)) continue;
        const P = h.at(k), f = P.f, up = P.u, l = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]];
        const add = (p, s, dx, dy, dz) => [p[0] + f[0] * dx + up[0] * dy + l[0] * dz * s, p[1] + f[1] * dx + up[1] * dy + l[1] * dz * s, p[2] + f[2] * dx + up[2] * dy + l[2] * dz * s];
        if (h.steam) list.push({ kind: 'steam', p: add(P.front, 1, -0.15, 0.45, 0), seed: 11 + list.length });
        if (h.fire) {
          // flames from the back of the engine bay (the exhaust side), across it, out of the wheel
          // arches, and from burning fluid pooling on the road under the engine
          const e = P.engine;
          list.push({ kind: 'fire', p: add(e, 1, -0.15, 0.30, 0), w: 0.30, seed: 21 + list.length, grow: 0 });
          list.push({ kind: 'fire', p: add(e, 1, 0.1, 0.22, -0.40), w: 0.20, seed: 31 + list.length, grow: 1.5 });
          list.push({ kind: 'fire', p: add(e, 1, 0.1, 0.22, 0.40), w: 0.20, seed: 41 + list.length, grow: 2.2 });
          list.push({ kind: 'fire', p: add(e, 1, -0.1, 0.0, 0), w: 0.28, seed: 51 + list.length, grow: 3.0, pool: true });
          list[list.length - 1].p[1] = 0.04;
        }
      }
      if (!list.length) hide();
    }
    function hide() { flames.hide(); smoke.hide(); embers.hide(); steamS.hide(); light.intensity = 0; }

    // tau: seconds since the replay ended (< 0: nothing yet); wind blows the smoke along +x, +z
    function update(tau) {
      if (!list.length || tau < 0) { hide(); return { fire: 0, steam: 0 }; }
      flames.begin(); smoke.begin(); embers.begin(); steamS.begin();
      let fireLevel = 0, steamLevel = 0, lx = 0, ly = 0, lz = 0, lw = 0;
      const wind = [0.55, 0, 0.25];
      for (const em of list) {
        if (em.kind === 'steam') {
          // hot coolant: strong at first, dying down over ~40 s
          const I = smooth(0, 0.6, tau) * (0.35 + 0.65 * Math.exp(-tau / 14));
          steamLevel = Math.max(steamLevel, I);
          const R = 34, life = 2.4;
          for (let n = Math.max(0, Math.floor((tau - life) * R)); n <= Math.floor(tau * R); n++) {
            const tb = n / R, age = tau - tb;
            if (age < 0 || age > life || rnd(n, em.seed) > I) continue;
            const a = age / life, r1 = rnd(n, em.seed + 1), r2 = rnd(n, em.seed + 2), r3 = rnd(n, em.seed + 3);
            const x = em.p[0] + (r1 - 0.5) * 0.5 + wind[0] * age * 0.6 + (r2 - 0.5) * age * 0.5, z = em.p[2] + (r3 - 0.5) * 0.5 + wind[2] * age * 0.6 + (r1 - 0.5) * age * 0.4;
            const y = em.p[1] + age * (1.0 - 0.2 * age) + r2 * 0.1;
            steamS.add(x, y, z, 0.2 + a * 0.9, r3 * 6.28 + age * 0.4, 0.93, 0.94, 0.95, 0.34 * Math.sin(Math.PI * Math.min(1, a * 1.15)) * (1 - a * 0.4), n & 3);
          }
          continue;
        }
        // fire: smoke from oil on the hot exhaust first, then flames that grow until well alight
        const tg = tau - em.grow;
        const Iflame = smooth(T_FLAME, T_FULL, tg) * (em.pool ? 0.75 : 1);
        const Ismoke = smooth(T_SMOKE, T_SMOKE + 2, tau) * (0.35 + 0.65 * smooth(T_FLAME, T_FULL, tg));
        fireLevel = Math.max(fireLevel, Iflame);
        const w = em.w * (em.pool ? 0.6 + 0.8 * smooth(0, 14, tg) : 1);
        // flames: about a metre tall when well alight
        const R = 85, life = 0.75;
        if (Iflame > 0.01) for (let n = Math.max(0, Math.floor((tau - life) * R)); n <= Math.floor(tau * R); n++) {
          const tb = n / R, age = tau - tb, lf = life * (0.55 + 0.45 * rnd(n, em.seed + 9));
          if (age < 0 || age > lf || rnd(n, em.seed) > smooth(T_FLAME, T_FULL, tb - em.grow) * (em.pool ? 0.75 : 1)) continue;
          const a = age / lf, r1 = rnd(n, em.seed + 1), r2 = rnd(n, em.seed + 2), r3 = rnd(n, em.seed + 3), r4 = rnd(n, em.seed + 4);
          const ang = r1 * Math.PI * 2, rad = Math.sqrt(r2) * w;
          const sway = Math.sin(tb * 7 + r3 * 6) * 0.08 * a + Math.sin(tau * 3.1 + r4 * 4) * 0.05 * a;
          const x = em.p[0] + Math.cos(ang) * rad * (1 - 0.5 * a) + wind[0] * age * 0.5 + sway, z = em.p[2] + Math.sin(ang) * rad * (1 - 0.5 * a) + wind[2] * age * 0.5 + sway * 0.6;
          const y = em.p[1] + age * (0.55 + 0.6 * r4) * (0.6 + 0.4 * Iflame) + 0.05;
          const size = (0.16 + 0.26 * r3) * (0.6 + 0.4 * Iflame) * (a < 0.25 ? 0.6 + 1.6 * a : 1.0 - 0.75 * (a - 0.25));
          // white-yellow core -> orange -> deep red, fading
          const cr = 1.0, cg = a < 0.2 ? 0.82 - a * 1.2 : 0.58 - 0.5 * a, cb = a < 0.15 ? 0.45 - a * 2.4 : 0.08 * (1 - a);
          const alpha = (a < 0.1 ? a / 0.1 : 1 - (a - 0.1) / 0.9) * 0.55 * (0.5 + 0.5 * Iflame);
          flames.add(x, y, z, size, r4 * 6.28 + age * (r1 - 0.5) * 3, cr, Math.max(0.05, cg), Math.max(0, cb), alpha, n & 3);
          lx += x * alpha; ly += y * alpha; lz += z * alpha; lw += alpha;
        }
        // smoke: dark and sooty, rising and spreading downwind
        const Rs = 26, lifeS = 5.5;
        if (Ismoke > 0.01) for (let n = Math.max(0, Math.floor((tau - lifeS) * Rs)); n <= Math.floor(tau * Rs); n++) {
          const tb = n / Rs, age = tau - tb;
          const Ib = smooth(T_SMOKE, T_SMOKE + 2, tb) * (0.35 + 0.65 * smooth(T_FLAME, T_FULL, tb - em.grow));
          if (age < 0 || age > lifeS || rnd(n, em.seed + 20) > Ib) continue;
          const a = age / lifeS, r1 = rnd(n, em.seed + 21), r2 = rnd(n, em.seed + 22), r3 = rnd(n, em.seed + 23);
          const rise = (0.7 + 0.5 * r1) * (0.6 + 0.4 * Ib);
          const x = em.p[0] + (r2 - 0.5) * w * 2 + wind[0] * age * (0.4 + 0.5 * a) + (r3 - 0.5) * age * 0.4;
          const z = em.p[2] + (r3 - 0.5) * w * 2 + wind[2] * age * (0.4 + 0.5 * a) + (r1 - 0.5) * age * 0.4;
          const y = em.p[1] + 0.5 + age * rise * (1 - 0.25 * a);
          const g = 0.09 + 0.12 * a + 0.08 * r2 * (1 - Ib);   // darker when the fire is big
          smoke.add(x, y, z, (0.3 + 0.25 * r1) * (1 + a * 3) * (0.6 + 0.4 * Ib), r3 * 6.28 + age * (r2 - 0.5) * 0.6, g, g * 0.96, g * 0.93, 0.6 * Math.sin(Math.PI * Math.min(1, a * 1.1 + 0.05)) * (1 - 0.5 * a), n & 3, 0.55 * Ib * Math.max(0, 1 - a * 6));
        }
        // embers: sparks lifted by the flames
        const Re = 16, lifeE = 2.2;
        if (Iflame > 0.2) for (let n = Math.max(0, Math.floor((tau - lifeE) * Re)); n <= Math.floor(tau * Re); n++) {
          const tb = n / Re, age = tau - tb;
          if (age < 0 || age > lifeE || rnd(n, em.seed + 40) > smooth(T_FLAME + 1, T_FULL, tb - em.grow) * 0.8) continue;
          const a = age / lifeE, r1 = rnd(n, em.seed + 41), r2 = rnd(n, em.seed + 42), r3 = rnd(n, em.seed + 43);
          const x = em.p[0] + (r1 - 0.5) * w + wind[0] * age + Math.sin(age * 5 + r2 * 6) * 0.15, z = em.p[2] + (r2 - 0.5) * w + wind[2] * age + Math.cos(age * 4 + r3 * 6) * 0.15;
          const y = em.p[1] + 0.3 + age * (1.4 + 1.0 * r3) - 0.4 * age * age;
          embers.add(x, y, z, 0.03 + 0.02 * r1, 0, 1.0, 0.55 + 0.3 * r2, 0.15, 0.9 * (1 - a));
        }
      }
      flames.end(); smoke.end(); embers.end(); steamS.end();
      // the fire lights its surroundings, flickering
      if (lw > 0) {
        light.position.set(lx / lw, ly / lw + 0.2, lz / lw);
        const flicker = 0.75 + 0.15 * Math.sin(tau * 17.3) + 0.1 * Math.sin(tau * 31.7 + 1.3);
        light.intensity = 18 * fireLevel * flicker;
      } else light.intensity = 0;
      return { fire: fireLevel, steam: steamLevel };
    }
    return { set, update, hide, get active() { return list.length > 0; }, dispose() { hide(); flames.dispose(); smoke.dispose(); embers.dispose(); steamS.dispose(); scene.remove(light); } };
  }

  // the results note for a list of assess() results (multi: label them car A / car B by unit)
  function describe(list, multi) {
    const who = (h) => multi ? `Car ${h.unit ? 'B' : 'A'}: the` : 'The';
    return (list.some(h => h.fire) ? 'Fire. ' : 'Steam. ') + list.map(h => h.fire
      ? `${who(h)} engine was driven ${Math.round(h.engineBack * 100)} cm back toward the firewall, crushing the fuel and oil lines against the hot exhaust, so the engine bay catches fire after the crash.`
      : `${who(h)} front was crushed back to the radiator, so hot coolant vents as steam.`).join(' ') + ' Shown in real time once the replay ends.';
  }
  // live readout rows during the aftermath (levels from Effects.update)
  function liveRows(list, after, lv) {
    if (!(after > 0)) return [];
    const fire = list.some(h => h.fire);
    return [['After the crash', `${after.toFixed(1)} s`], fire ? ['Engine bay', lv.fire > 0.02 ? (lv.fire < 0.9 ? 'fire spreading' : 'on fire') : 'smoking', 'bad'] : ['Radiator', 'venting steam']];
  }

  // (sprites, puffTexture and puffs: also used by the games' explosions, smoke and dust)
  const api = { ENGINE_BACK, RADIATOR, T_SMOKE, T_FLAME, T_FULL, assess, describe, liveRows, Effects, sprites, puffTexture, puffs, tyres, exhaust, SMOKE, DUST, TYRE, FLAME };
  if (typeof module === 'object' && module.exports) module.exports = api;
  return api;
})();
