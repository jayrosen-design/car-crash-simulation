/* The Destruction mode's look: dusk, the heavy vehicles, dents, explosions and fire, the glow.
 *
 * DUSK: the light for RaceRender.create (a low orange sun down Harbor Blvd, a violet-blue sky, warm
 * haze, more windows lit).
 *
 * create(R, level, opts) adds to the Race renderer's scene:
 * - the bus, the box truck and the gas tanker: one instanced set each (one draw call per material),
 *   painted per instance; the truck's cab and the tanker's tractor are the cabover semi's model
 *   (models/semi.glb.js, when it's loaded), the rest built from boxes and cylinders;
 * - dents: every instanced vehicle (and the Race renderer's instanced cars) is bent by its wreck's cage
 *   amounts (front, rear, left, right, roof) and a scorch, applied in the vertex and fragment
 *   shaders: the end that hit something is squashed back, a side pushed in, a roof flattened;
 * - the junction's dressing: the gas station's canopy and kiosk, neon signs, light pools under the
 *   street lights, the traffic lights' lamps, steam from the manholes, the pickups;
 * - headlights and tail lights on the traffic;
 * - explosions: a flash, a fireball that burns out into a column of smoke, dust driven out along the
 *   ground, a shockwave, burning bits thrown clear trailing smoke, embers, a scorch mark left behind,
 *   and a shake of the camera;
 * - marks: rubber and gouges on the road; puff: smoke off sliding tyres and dust (CrashFire.puffs);
 * - burning wrecks: flames and smoke that follow each wreck;
 * - a few point lights (a fixed pool, so no shader is rebuilt when a fire starts) given to the
 *   brightest fires and blasts;
 * - bloom: the glow of the fire, sparks and neon (the finishing pass, post.js), off on
 *   touch screens.
 * Every effect is a function of time since it started (seeded per particle), as in fire.js.
 *
 * Uses window.THREE, FX (fx.js) and CrashFire's sprites (fire.js).
 */
const DestructionLook = (() => {
  'use strict';
  const T = THREE;

  // ---------------------------------------------------------------- the light at dusk (RaceRender.DUSK)
  const DUSK = RaceRender.DUSK;
  // the traffic's paints (sRGB)
  const PAINTS = [0xa3161f, 0x1d4fa3, 0xe9e9e6, 0x121315, 0x9ea3a8, 0xd9581c, 0xe6b81e, 0x1f6b43];
  const BUS_PAINTS = [0xd8a21c, 0xc22a22, 0x2a5fb0, 0x2d8a4e];
  const rnd = (i, k) => { let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(k + 0x27d4eb2f, 0xc2b2ae35); h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; return (h >>> 0) / 4294967296; };

  // ---------------------------------------------------------------- dents (a shader patch)
  // a wreck's cage (wrecks.js: offsets on a grid of points over its box) is a row of the texture
  // uCage; instance attribute dent: that row + 1 (0: none), and how burnt it is (0..1); uniforms: the
  // model's box (centre, half sizes) in its own coordinates
  const CAGE = DestructionWrecks.CAGE, CAGE_N = CAGE[0] * CAGE[1] * CAGE[2], CAGE_ROWS = 128;
  function dentPatch(mat, centre, half, cage) {
    const prev = mat.onBeforeCompile, was = mat.customProgramCacheKey();
    mat.onBeforeCompile = (sh, r) => {
      if (prev) prev(sh, r);
      sh.uniforms.uDentC = { value: new T.Vector3(...centre) }; sh.uniforms.uDentH = { value: new T.Vector3(...half) }; sh.uniforms.uCage = { value: cage };
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
attribute vec2 dent; uniform vec3 uDentC; uniform vec3 uDentH; uniform sampler2D uCage; varying float vBurnt; varying float vCrush;
vec3 cagePt(ivec3 p) { return texelFetch(uCage, ivec2((p.x * ${CAGE[1]} + p.y) * ${CAGE[2]} + p.z, int(dent.x) - 1), 0).xyz; }`)
        .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
vec3 dentOff = vec3(0.0);
vBurnt = dent.y; vCrush = 0.0;
if (dent.x > 0.5) {
  vec3 cell = 2.0 * uDentH / vec3(${CAGE.map(n => (n - 1).toFixed(1)).join(', ')});
  vec3 g = clamp((position - uDentC + uDentH) / (2.0 * uDentH), 0.0, 1.0) * vec3(${CAGE.map(n => (n - 1).toFixed(1)).join(', ')});
  ivec3 c = min(ivec3(g), ivec3(${CAGE.map(n => n - 2).join(', ')}));
  vec3 f = g - vec3(c);
  vec3 a0 = cagePt(c), a1 = cagePt(c + ivec3(1, 0, 0)), a2 = cagePt(c + ivec3(0, 1, 0)), a3 = cagePt(c + ivec3(1, 1, 0));
  vec3 a4 = cagePt(c + ivec3(0, 0, 1)), a5 = cagePt(c + ivec3(1, 0, 1)), a6 = cagePt(c + ivec3(0, 1, 1)), a7 = cagePt(c + ivec3(1, 1, 1));
  vec3 y0 = mix(mix(a0, a1, f.x), mix(a2, a3, f.x), f.y), y1 = mix(mix(a4, a5, f.x), mix(a6, a7, f.x), f.y);
  dentOff = mix(y0, y1, f.z);
  // the bent surface's normal, from the offset's slope along each axis
  vec3 gx = vec3(1.0, 0.0, 0.0) + mix(mix(a1 - a0, a3 - a2, f.y), mix(a5 - a4, a7 - a6, f.y), f.z) / cell.x;
  vec3 gy = vec3(0.0, 1.0, 0.0) + mix(mix(a2 - a0, a3 - a1, f.x), mix(a6 - a4, a7 - a5, f.x), f.z) / cell.y;
  vec3 gz = vec3(0.0, 0.0, 1.0) + (y1 - y0) / cell.z;
  vec3 bent = objectNormal.x * cross(gy, gz) + objectNormal.y * cross(gz, gx) + objectNormal.z * cross(gx, gy);
  if (dot(bent, bent) > 1e-6) objectNormal = normalize(bent);
  vCrush = clamp(length(dentOff) * 2.5, 0.0, 1.0);
  // creased metal
  dentOff += 0.06 * vCrush * sin(position.x * 7.1 + position.y * 5.3) * sin(position.z * 6.7 - position.x * 3.1) * normal;
}`)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += dentOff;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vBurnt; varying float vCrush;')
        .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.04, 0.035), clamp(vBurnt, 0.0, 0.92));
diffuseColor.rgb *= 1.0 - 0.25 * vCrush;`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.95, clamp(vBurnt, 0.0, 1.0));');
    };
    mat.customProgramCacheKey = () => 'dent:' + was;   // (the same code for every car: one shader, not one per material)
    mat.needsUpdate = true;
  }
  function addDentAttrs(geo, count) {
    if (!geo.attributes.dent) geo.setAttribute('dent', new T.InstancedBufferAttribute(new Float32Array(2 * count), 2).setUsage(T.DynamicDrawUsage));
  }

  // ---------------------------------------------------------------- the heavy vehicles' meshes
  // parts by material: [[geometry, material key], ...], the model's origin at its middle on the
  // ground, x along it. semi: the cabover tractor's parsed model (CAB: cab, sleeper, front wheels and
  // frame rails; FRAME: the rear fenders and fifth wheel; REAR: the drive axles), or null
  const SEMI_CAB = 3.1;   // the semi's cab and sleeper, from its front (m)
  function heavyParts(key, H, semi) {
    const L = H.length, W = H.width, parts = { paint: [], white: [], glass: [], dark: [], metal: [], tank: [], head: [], tail: [], sign: [], tyre: [] };
    const seg = (v) => Math.max(1, Math.round(v / 0.6));   // (points enough for a dent to show)
    const box = (k, w, h, d, x, y, z) => { const g = new T.BoxGeometry(w, h, d, seg(w), seg(h), seg(d)); g.translate(x, y, z); parts[k].push(g); };
    const wheel = (x, z, r) => { const g = new T.CylinderGeometry(r, r, 0.32, 16); g.rotateX(Math.PI / 2); g.translate(x, r, z); parts.tyre.push(g); };
    const axles = (xs, r) => { for (const x of xs) for (const z of [-(W / 2 - 0.2), W / 2 - 0.2]) wheel(x, z, r); };
    const lamps = (xf, yH, yT) => {
      for (const z of [-(W / 2 - 0.3), W / 2 - 0.3]) { box('head', 0.06, 0.18, 0.32, xf + 0.02, yH, z); box('tail', 0.06, 0.24, 0.2, -L / 2 - 0.02, yT, z); }
    };
    const S = semi && window.RIG_PHYS && window.RIG_PHYS.semi;
    // the semi's parts, its front at the vehicle's front; its materials are named after the slots here
    const model = (names) => {
      const dx = L / 2 - S.hi[0];
      semi.scene.updateMatrixWorld(true);
      semi.scene.traverse((o) => {
        if (!o.isMesh) return;
        let top = o;
        while (top.parent && !names.includes(top.name)) top = top.parent;
        if (!names.includes(top.name)) return;
        const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld); g.translate(dx, 0, 0);
        parts[parts[o.material.name] ? o.material.name : 'dark'].push(g);
      });
      return S.hi[0] - SEMI_CAB + dx;   // where the sleeper ends
    };
    const tails = (yT) => { for (const z of [-(W / 2 - 0.3), W / 2 - 0.3]) box('tail', 0.06, 0.24, 0.2, -L / 2 - 0.02, yT, z); };
    if (key === 'truck' && S) {
      const back = model(['CAB']), bl = back - 0.15 + L / 2, bx = (back - 0.15 - L / 2) / 2;
      box('white', bl, 2.9, W, bx, 2.0, 0);                       // the box
      box('paint', bl, 0.25, W + 0.03, bx, 1.3, 0);                // its stripe
      box('dark', bl, 0.35, W - 0.4, bx, 0.55, 0);                 // its floor
      axles([-L / 2 + 2.0, -L / 2 + 3.2], 0.48);
      tails(0.9);
    } else if (key === 'tanker' && S) {
      const back = model(['CAB', 'FRAME', 'REAR']), rear = S.lo[0] + L / 2 - S.hi[0];
      box('dark', rear + L / 2 - 0.15, 0.4, 1.2, (rear - L / 2 + 0.15) / 2, 0.75, 0);   // the trailer's frame
      const t0 = -L / 2 + 0.25, t1 = back - 0.2, tl = t1 - t0, tx = (t0 + t1) / 2, r = 1.15;
      const tank = new T.CylinderGeometry(r, r, tl, 28, 1); tank.rotateZ(Math.PI / 2); tank.translate(tx, 2.25, 0); parts.tank.push(tank);
      for (const s of [-1, 1]) { const cap = new T.SphereGeometry(r, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2); cap.scale(0.35, 1, 1); cap.rotateZ(-s * Math.PI / 2); cap.translate(tx + s * tl / 2, 2.25, 0); parts.tank.push(cap); }
      box('dark', tl * 0.6, 0.18, 0.5, tx, 3.43, 0);               // the catwalk on top
      for (const s of [-1, 1]) box('sign', 0.04, 0.5, 0.5, tx + s * (tl / 2 - 0.8), 2.25, 0);
      for (const z of [-1.16, 1.16]) box('sign', 0.6, 0.6, 0.03, tx - tl * 0.3, 2.0, z);
      axles([-L / 2 + 1.0, -L / 2 + 2.3], 0.52);
      tails(1.0);
    } else if (key === 'bus') {
      box('paint', L, 1.0, W, 0, 0.85, 0);                       // lower body
      box('glass', L - 0.3, 1.15, W + 0.02, -0.1, 1.95, 0);        // the window band
      box('paint', 0.1, 1.15, W - 0.1, L / 2 - 0.08, 1.95, 0);    // (front pillar)
      box('white', L, 0.55, W, 0, 2.8, 0);                         // roof band
      box('glass', 0.08, 1.4, W - 0.25, L / 2 + 0.01, 1.85, 0);    // windscreen
      box('sign', 0.06, 0.32, W - 0.6, L / 2 + 0.03, 2.82, 0);     // destination sign
      box('dark', L - 0.4, 0.28, W - 0.2, 0, 0.36, 0);             // underside
      box('white', 2.6, 0.3, 1.2, -1.5, 3.2, 0);                   // the roof unit
      axles([L / 2 - 2.3, -L / 2 + 3.3], 0.52);
      lamps(L / 2, 0.75, 0.9);
    } else if (key === 'truck') {
      const cab = 2.3, xc = L / 2 - cab / 2;
      box('paint', cab, 1.5, W, xc, 1.25, 0);                      // the cab
      box('glass', 0.08, 0.9, W - 0.2, L / 2 + 0.01, 2.05, 0);
      box('paint', cab - 0.4, 0.9, W, xc - 0.2, 2.05, 0);
      box('glass', cab - 0.8, 0.7, W + 0.02, xc + 0.1, 2.1, 0);
      box('white', L - cab - 0.2, 2.9, W, -cab / 2 - 0.1, 2.0, 0);   // the box
      box('paint', L - cab - 0.2, 0.25, W + 0.03, -cab / 2 - 0.1, 1.3, 0);   // its stripe
      box('dark', L - 0.3, 0.35, W - 0.4, 0, 0.55, 0);             // chassis
      axles([L / 2 - 1.5, -L / 2 + 2.0, -L / 2 + 3.2], 0.48);
      lamps(L / 2, 0.85, 0.9);
    } else {   // tanker: tractor and a polished tank
      const cab = 2.9, xc = L / 2 - cab / 2;
      box('paint', cab, 1.7, W, xc, 1.4, 0);
      box('paint', 1.2, 0.9, W, xc + 0.5, 2.6, 0);
      box('glass', 0.08, 0.85, W - 0.2, L / 2 + 0.01, 2.45, 0);
      box('glass', 1.0, 0.65, W + 0.02, xc + 0.6, 2.5, 0);
      box('dark', L - 0.3, 0.4, 1.2, 0, 0.75, 0);                  // chassis
      const tl = L - cab - 0.5, tx = -cab / 2 - 0.15, r = 1.15;
      const tank = new T.CylinderGeometry(r, r, tl, 28, 1); tank.rotateZ(Math.PI / 2); tank.translate(tx, 2.25, 0); parts.tank.push(tank);
      for (const s of [-1, 1]) { const cap = new T.SphereGeometry(r, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2); cap.scale(0.35, 1, 1); cap.rotateZ(-s * Math.PI / 2); cap.translate(tx + s * tl / 2, 2.25, 0); parts.tank.push(cap); }
      box('dark', tl * 0.6, 0.18, 0.5, tx, 3.43, 0);               // the catwalk on top
      for (const s of [-1, 1]) box('sign', 0.04, 0.5, 0.5, tx + s * (tl / 2 - 0.8), 2.25, 0);   // (placards: drawn on the sides below)
      for (const z of [-1.16, 1.16]) box('sign', 0.6, 0.6, 0.03, tx - tl * 0.3, 2.0, z);
      axles([L / 2 - 1.4, -L / 2 + 1.0, -L / 2 + 2.3, L / 2 - cab - 0.6], 0.52);
      lamps(L / 2, 0.9, 1.0);
    }
    return parts;
  }
  function heavyMaterials(env) {
    return {
      paint: new T.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.3, roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.2, envMap: env }),
      white: new T.MeshStandardMaterial({ color: 0xdcdad4, metalness: 0.1, roughness: 0.55, envMap: env }),
      glass: new T.MeshStandardMaterial({ color: 0x10161d, metalness: 0.6, roughness: 0.08, envMap: env }),
      dark: new T.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.8 }),
      metal: new T.MeshStandardMaterial({ color: 0x8c9096, metalness: 0.9, roughness: 0.35, envMap: env }),
      tank: new T.MeshStandardMaterial({ color: 0xd6dbe0, metalness: 1.0, roughness: 0.18, envMap: env }),
      head: new T.MeshStandardMaterial({ color: 0xfff4dc, emissive: 0xfff0d0, emissiveIntensity: 2.0 }),
      tail: new T.MeshStandardMaterial({ color: 0x8a1010, emissive: 0xff2a1a, emissiveIntensity: 1.6 }),
      sign: new T.MeshStandardMaterial({ color: 0xf08a1a, emissive: 0xf07a10, emissiveIntensity: 0.9 }),
      tyre: new T.MeshStandardMaterial({ color: 0x141517, roughness: 0.92 }),
    };
  }

  // ---------------------------------------------------------------- textures drawn on a canvas
  function canvasTex(w, h, draw) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 4;
    return t;
  }
  // (no mipmaps: these lie on the road, and at a flat angle a mipmap is one flat colour, with a hard edge)
  const radial = (stops) => { const t = canvasTex(128, 128, (g, w, h) => { const gr = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); for (const [p, c] of stops) gr.addColorStop(p, c); g.fillStyle = gr; g.fillRect(0, 0, w, h); }); t.generateMipmaps = false; t.minFilter = T.LinearFilter; return t; };
  function neonTex(text, color) {
    return canvasTex(512, 128, (g, w, h) => {
      g.font = 'italic 800 84px "Barlow Condensed", "Arial Narrow", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = color; g.shadowBlur = 26; g.fillStyle = color;
      for (let i = 0; i < 3; i++) g.fillText(text, w / 2, h / 2 + 4);
      g.shadowBlur = 0; g.fillStyle = '#ffffff'; g.globalAlpha = 0.85; g.fillText(text, w / 2, h / 2 + 4);
    });
  }

  /* R: RaceRender; level: junction.js; opts: { touch } */
  function create(R, level, opts = {}) {
    const scene = R.scene, camera = R.camera, renderer = R.renderer, env = scene.environment;
    const touch = !!opts.touch;
    const group = new T.Group(); scene.add(group);

    // ------------------------------------------------ the wrecks' cages: a row of the texture each
    const cageData = new Float32Array(4 * CAGE_N * CAGE_ROWS), cageTex = new T.DataTexture(cageData, CAGE_N, CAGE_ROWS, T.RGBAFormat, T.FloatType);
    const cageRows = new Array(CAGE_ROWS).fill(null);
    let cageUsed = 0;
    // the row of this frame's next cage (written only if it isn't there already) + 1; 0: not dented
    function cageRow(cage) {
      if (!cage || cageUsed >= CAGE_ROWS) return 0;
      const r = cageUsed++;
      if (cageRows[r] !== cage) {
        for (let a = 0, o = 4 * CAGE_N * r; a < CAGE_N; a++, o += 4) { cageData[o] = cage[3 * a]; cageData[o + 1] = cage[3 * a + 1]; cageData[o + 2] = cage[3 * a + 2]; }
        cageRows[r] = cage; cageTex.needsUpdate = true;
      }
      return r + 1;
    }

    // ------------------------------------------------ heavy vehicles: instanced sets
    const heavy = {};
    function prepareHeavy(specs, capacity, semi) {
      const mats = heavyMaterials(env);
      for (const key of ['bus', 'truck', 'tanker']) {
        const H = specs[key], parts = heavyParts(key, H, semi), meshes = [];
        for (const [mk, list] of Object.entries(parts)) {
          if (!list.length) continue;
          const g = window.mergeGeometries(list.map(x => x.index ? x.toNonIndexed() : x).map(x => { for (const k of Object.keys(x.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') x.deleteAttribute(k); if (!x.attributes.uv) x.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(2 * x.attributes.position.count), 2)); return x; }));
          addDentAttrs(g, capacity);
          const m = mats[mk].clone();
          if (mk !== 'head' && mk !== 'tail' && mk !== 'sign') dentPatch(m, [0, H.height / 2, 0], [H.length / 2, H.height / 2, H.width / 2], cageTex);
          const im = new T.InstancedMesh(g, m, capacity);
          im.castShadow = mk !== 'glass'; im.receiveShadow = true; im.frustumCulled = false; im.count = 0;
          im.instanceMatrix.setUsage(T.DynamicDrawUsage);
          im.userData.occluder = true;
          if (mk === 'paint') im.instanceColor = new T.InstancedBufferAttribute(new Float32Array(3 * capacity).fill(1), 3);
          scene.add(im);
          meshes.push(im);
        }
        heavy[key] = { meshes, paint: meshes.find(m => m.instanceColor), used: 0, H, geos: meshes.map(m => m.geometry) };
      }
    }
    // the Race renderer's cars get the same dents
    const carDent = {};
    function patchCars(specs) {
      for (const key of ['lexus', 'mustang']) {
        const set = R.carMeshes[key], S = specs[key], Hh = S.height || 1.5;
        if (!set) continue;
        const cap = set.body[0].instanceMatrix.count;
        for (const im of set.body) { addDentAttrs(im.geometry, cap); im.userData.occluder = true; if (im.material.userData.cls !== 'glass') dentPatch(im.material, [S.xMin + S.length / 2, Hh / 2, 0], [S.length / 2, Hh / 2, S.width / 2], cageTex); }
        for (const im of set.wheelMeshes) im.userData.occluder = true;
        carDent[key] = set.body.map(im => im.geometry);
      }
    }
    const C = new T.Color();
    function setDents(geos, i, d) {
      const row = d ? cageRow(d.cage) : 0, burnt = d ? d.burnt : 0;
      for (const g of geos) { const A = g.attributes.dent.array; A[2 * i] = row; A[2 * i + 1] = burnt; }
    }
    // draw heavy vehicle i of `key` with matrix M (origin: its middle on the ground); dents: null, or
    // { cage (wrecks.js), burnt (0..1) }
    function drawHeavy(key, i, M, paint, dents) {
      const set = heavy[key];
      if (!set) return;
      for (const im of set.meshes) im.setMatrixAt(i, M);
      if (paint !== undefined) set.paint.setColorAt(i, C.setHex(paint));
      setDents(set.geos, i, dents);
      set.used = Math.max(set.used, i + 1);
    }
    const dentCar = (key, i, dents) => { if (carDent[key]) setDents(carDent[key], i, dents); };
    function endHeavy() {
      for (const key in heavy) {
        const set = heavy[key];
        for (const im of set.meshes) { im.count = set.used; im.instanceMatrix.needsUpdate = true; }
        if (set.paint.instanceColor) set.paint.instanceColor.needsUpdate = true;
        for (const g of set.geos) g.attributes.dent.needsUpdate = true;
        set.used = 0;
      }
      for (const key in carDent) for (const g of carDent[key]) g.attributes.dent.needsUpdate = true;
      cageUsed = 0;
    }

    // ------------------------------------------------ glow (bloom) sources and sprites
    const puffFlame = CrashFire.puffTexture('flame'), puffSmoke = CrashFire.puffTexture('smoke');
    const glowTex = radial([[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,255,255,0.55)'], [1, 'rgba(255,255,255,0)']]);
    const smoke = CrashFire.sprites(scene, touch ? 900 : 2400, false, puffSmoke, 5, 0.5);
    const flames = CrashFire.sprites(scene, touch ? 900 : 1800, true, puffFlame, 7, 0.3);
    const glows = CrashFire.sprites(scene, 600, true, glowTex, 8, 0.6, { plain: true });        // headlights, the flash, pickups
    const embers = new FX.Particles(scene, touch ? 1200 : 2500, { ground: (x, z) => level.groundAt(x, z).h });
    const marks = new FX.Marks(scene, touch ? 1200 : 4000, 512);
    const TINT = { day: [1, 0.98, 0.95], dusk: [0.74, 0.62, 0.6], night: [0.4, 0.42, 0.5] }[level.look] || [1, 1, 1];
    const loose = CrashFire.puffs(touch ? 300 : 700, TINT), puff = loose.add, { DUST } = CrashFire;
    let detail = 1;   // how much of each effect to make (0 to 1): the game sets it by the picture's quality

    // ------------------------------------------------ lights: a fixed pool
    const pool = [];
    for (let i = 0; i < (touch ? 2 : 4); i++) { const L = new T.PointLight(0xff7a2e, 0, 40, 1.6); L.castShadow = false; scene.add(L); pool.push(L); }

    // ------------------------------------------------ the junction's dressing
    const gs = level.gas;
    {
      // the canopy: a slab on four posts, lit underneath
      const cp = gs.canopy;
      const slab = new T.Mesh(new T.BoxGeometry(cp.hx * 2, 0.9, cp.hz * 2), new T.MeshStandardMaterial({ color: 0xe8e6e0, roughness: 0.5 }));
      slab.position.set(cp.x, cp.height + 0.45, cp.z); slab.castShadow = true; slab.receiveShadow = true; slab.userData.occluder = true; group.add(slab);
      const band = new T.Mesh(new T.BoxGeometry(cp.hx * 2 + 0.06, 0.38, cp.hz * 2 + 0.06), new T.MeshStandardMaterial({ color: 0xc8261e, emissive: 0xd8301e, emissiveIntensity: 0.8 }));
      band.position.set(cp.x, cp.height + 0.55, cp.z); group.add(band);
      const under = new T.Mesh(new T.PlaneGeometry(cp.hx * 2 - 0.4, cp.hz * 2 - 0.4), new T.MeshBasicMaterial({ color: 0xfff6e6 }));
      under.rotation.x = Math.PI / 2; under.position.set(cp.x, cp.height - 0.01, cp.z); group.add(under);
      const glowU = under.clone(); glowU.material = new T.MeshBasicMaterial({ color: 0x8a8070 }); glowU.layers.set(3); group.add(glowU);
      for (const [x, z] of [[21, 26], [21, 36], [39, 26], [39, 36]]) { const p = new T.Mesh(new T.CylinderGeometry(0.25, 0.25, cp.height, 12), new T.MeshStandardMaterial({ color: 0xd8d6d0, roughness: 0.5 })); p.position.set(x, cp.height / 2, z); p.castShadow = true; group.add(p); }
      // the canopy's light on the forecourt (a real light: fixed for the whole game)
      const L = new T.PointLight(0xfff0d8, 60, 30, 1.4); L.position.set(cp.x, cp.height - 0.6, cp.z); scene.add(L);
      // the kiosk's lit front and the price sign
      const k = gs.kiosk, win = new T.Mesh(new T.PlaneGeometry(k.hx * 1.6, 2.2), new T.MeshBasicMaterial({ color: 0xfff1cc }));
      win.position.set(k.x, 1.5, k.z - k.hz - 0.02); win.rotation.y = Math.PI; group.add(win);
    }
    // neon: signs on the buildings nearest the junction, facing the streets
    const NEON = [['DINER', '#ff3a6e'], ['HOTEL', '#38d7ff'], ['BAR', '#ff9b2e'], ['PIZZA', '#ffd23a'], ['OPEN 24H', '#62ff7a'], ['CINEMA', '#c66bff'], ['GAS', '#ff3a3a'], ['DONUTS', '#ff6bd2']];
    const neonList = [];
    {
      const near = level.buildings.filter(b => Math.hypot(b.x, b.z) < 120 && b !== gs.kiosk).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z)).slice(0, 7);
      near.forEach((b, i) => {
        // the face toward the nearer street
        const toMain = Math.abs(b.x) - b.hx, toHarbor = Math.abs(b.z) - b.hz;
        let x, z, ry;
        if (toMain < toHarbor) { x = b.x - Math.sign(b.x) * (b.hx + 0.08); z = b.z + (rnd(i, 3) - 0.5) * b.hz; ry = b.x > 0 ? -Math.PI / 2 : Math.PI / 2; }
        else { z = b.z - Math.sign(b.z) * (b.hz + 0.08); x = b.x + (rnd(i, 3) - 0.5) * b.hx; ry = b.z > 0 ? Math.PI : 0; }
        const [text, col] = NEON[i % NEON.length];
        neonList.push({ x, z, y: 6 + rnd(i, 5) * 6, ry, text, col });
      });
      neonList.push({ x: gs.kiosk.x, z: gs.kiosk.z - gs.kiosk.hz - 0.1, y: 3.4, ry: Math.PI, text: 'GAS · FOOD', col: '#ff3a3a' });
      for (const n of neonList) {
        const tex = neonTex(n.text, n.col);
        const m = new T.Mesh(new T.PlaneGeometry(7, 1.75), new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
        m.position.set(n.x, level.terrain(n.x, n.z) + n.y, n.z); m.rotation.y = n.ry; group.add(m);
        const g = m.clone(); g.material = new T.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.8 }); g.layers.set(3); group.add(g);
      }
    }
    RaceRender.buildLampPools(group, level);
    // manholes that steam
    const vents = [[-3.5, -40], [4, 30], [-30, 5.5], [60, -6]].map(([x, z], i) => ({ x, z, seed: 300 + i }));

    // ------------------------------------------------ pickups: glowing icons
    const pickTex = {
      mult2: canvasTex(128, 128, (g, w, h) => { g.fillStyle = '#2b8cff'; g.beginPath(); g.arc(64, 64, 60, 0, 7); g.fill(); g.fillStyle = '#fff'; g.font = 'italic 900 64px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('×2', 64, 68); }),
      mult4: canvasTex(128, 128, (g, w, h) => { g.fillStyle = '#b04cff'; g.beginPath(); g.arc(64, 64, 60, 0, 7); g.fill(); g.fillStyle = '#fff'; g.font = 'italic 900 64px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('×4', 64, 68); }),
      cash: canvasTex(128, 128, (g, w, h) => { g.fillStyle = '#1fbf5a'; g.beginPath(); g.arc(64, 64, 60, 0, 7); g.fill(); g.fillStyle = '#fff'; g.font = '900 76px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('$', 64, 70); }),
    };
    const pickMeshes = level.pickups.map((p) => {
      const tex = p.kind === 'cash' ? pickTex.cash : p.mult === 4 ? pickTex.mult4 : pickTex.mult2;
      const m = new T.Mesh(new T.PlaneGeometry(1.8, 1.8), new T.MeshBasicMaterial({ map: tex, transparent: true, side: T.DoubleSide, toneMapped: false }));
      const ring = new T.Mesh(new T.TorusGeometry(1.15, 0.07, 8, 40), new T.MeshBasicMaterial({ color: p.kind === 'cash' ? 0x6dffa0 : p.mult === 4 ? 0xe0a0ff : 0x9ccaff, toneMapped: false }));
      const g = new T.Group(); g.add(m, ring);
      const twin = ring.clone(); twin.layers.set(3); g.add(twin);
      g.position.set(p.x, level.groundAt(p.x, p.z).h + p.y, p.z); group.add(g);
      return g;
    });

    // ------------------------------------------------ explosions and fires (functions of time)
    const blasts = [];   // { x, y, z, r, size, t0, seed }
    let now = 0;
    const scorchTex = radial([[0, 'rgba(10,8,6,0.9)'], [0.55, 'rgba(14,10,8,0.6)'], [1, 'rgba(20,15,12,0)']]);
    const scorches = [];
    const ringMat = new T.MeshBasicMaterial({ color: 0xffb070, transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide, toneMapped: false });
    const rings = [];
    for (let i = 0; i < 8; i++) { const g = new T.RingGeometry(0.82, 1, 72); g.rotateX(-Math.PI / 2); const m = new T.Mesh(g, ringMat.clone()); m.visible = false; m.layers.set(2); group.add(m); rings.push(m); }
    function blast(x, y, z, r, size) {
      const seed = blasts.length * 7 + 13;
      blasts.push({ x, y, z, r, size, t0: now, seed, floor: level.terrain(x, z) });
      // scorch on the ground (kept), embers and blackened bits flying now
      const s = new T.Mesh(new T.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ map: scorchTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -5 }));
      const sc = Math.max(3, r * 0.45); s.scale.set(sc, 1, sc); s.position.set(x, level.terrain(x, z) + 0.06, z); s.renderOrder = 3; group.add(s); scorches.push(s);
      embers.spawn(x, y + 0.5, z, Math.round(70 * size), 'ember', [0, 1.2, 0]);
      embers.spawn(x, y + 0.5, z, Math.round(36 * size), 'debris', [0, 1.4, 0]);
      embers.spawn(x, y + 0.5, z, Math.round(120 * size), 'spark', [0, 1, 0]);
      const ring = rings.find(m => !m.visible) || rings[0];
      ring.visible = true; ring.userData = { t0: now, r, x, z, y: level.terrain(x, z) + 0.15 };
      shake(Math.min(1.6, size * 1.4), x, y, z);
    }

    // dust and smoke thrown out by a hit (size: about 1 for a hard one)
    function dust(x, y, z, size, vx = 0, vz = 0) {
      for (let i = Math.round(16 * size * detail); i > 0; i--) {
        const a = Math.random() * 6.283, v = (1.5 + 4.5 * Math.random()) * size;
        puff(DUST, x + (Math.random() - 0.5), y + 0.4 * Math.random(), z + (Math.random() - 0.5), Math.cos(a) * v + vx * 0.3, 0.5 + 2 * Math.random(), Math.sin(a) * v + vz * 0.3, (0.5 + 0.7 * Math.random()) * Math.min(1.4, size + 0.3), 1.2 + 1.3 * Math.random(), 0.5 + 0.14 * Math.random(), 0.4);
      }
    }

    // ------------------------------------------------ camera shake
    const shk = { on: !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches), amp: 0, t: 0, off: new T.Vector3(), roll: 0 };
    function shake(amount, x, y, z) {
      if (!shk.on) return;
      const d = x === undefined ? 0 : camera.position.distanceTo(new T.Vector3(x, y, z));
      shk.amp = Math.min(2, shk.amp + amount * Math.min(1, 40 / Math.max(10, d)));
    }
    const wob = (t, ph) => (Math.sin(2 * Math.PI * 13 * t + ph) + 0.6 * Math.sin(2 * Math.PI * 21 * t + 2.1 * ph) + 0.35 * Math.sin(2 * Math.PI * 37 * t + 3.7 * ph)) / 1.95;

    /* a burning bit thrown out of blast b: where it is a s after (on the ground once it has landed) */
    const BIT = [0, 0, 0];
    function bitAt(b, i, a) {
      const th = rnd(i, b.seed + 31) * 6.283, v = (6 + 12 * rnd(i, b.seed + 32)) * (0.5 + 0.6 * b.size), up = (7 + 9 * rnd(i, b.seed + 33)) * (0.5 + 0.6 * b.size);
      const land = (up + Math.sqrt(up * up + 19.62 * Math.max(0, b.y + 0.4 - b.floor))) / 9.81, t = Math.min(a, land);
      BIT[0] = b.x + Math.cos(th) * v * t; BIT[2] = b.z + Math.sin(th) * v * t; BIT[1] = Math.max(b.floor + 0.1, b.y + 0.5 + up * t - 4.905 * t * t);
      return BIT;
    }
    /* every frame. dt: s of game time; fires: [{ x, y, z, level 0..1, size (m), seed }];
     * lights: (brightest first, given the pool) ; traffic: [{ x, z, y, h, len, wid, heavy }] for
     * headlights; pickups taken: a Set of indices */
    function update(dt, fires, traffic, taken) {
      now += dt;
      smoke.begin(); flames.begin(); glows.begin();
      const lightsWanted = [];
      // explosions
      for (const b of blasts) {
        const a = now - b.t0, k = b.size;
        if (a > 12) continue;
        // the flash
        if (a < 0.25) { const f = 1 - a / 0.25; glows.add(b.x, b.y + 1, b.z, 5 * k * (1 + a * 3), 0, 1, 0.8, 0.5, 0.4 * f); lightsWanted.push([b.x, b.y + 2, b.z, 180 * k * f + 80 * k, 0xffb070]); }
        // the fireball: puffs flung out, slowing, rising, burning out from their edges in
        const n = Math.round((14 + 17 * k) * detail);
        for (let i = 0; i < n; i++) {
          const life = 0.7 + 0.7 * rnd(i, b.seed);
          if (a > life) continue;
          const t = a / life, th = rnd(i, b.seed + 1) * 6.283, ph = Math.acos(2 * rnd(i, b.seed + 2) - 1) * 0.6, sp = (5 + 9 * rnd(i, b.seed + 3)) * (0.6 + 0.5 * k);
          const dist = sp * (1 - Math.exp(-a * 3.2)) / 3.2;
          const x = b.x + Math.sin(ph) * Math.cos(th) * dist, z = b.z + Math.sin(ph) * Math.sin(th) * dist, y = b.y + 0.5 + Math.cos(ph) * dist * 0.8 + a * a * 2.2;
          const s = (1.6 + 2.4 * rnd(i, b.seed + 4)) * (0.7 + 0.6 * k) * (0.5 + 1.3 * Math.min(1, a * 2.5));
          // (a hot yellow core for an instant, then orange and red: many of them add up, so each is faint)
          const cg = t < 0.1 ? 0.72 : t < 0.5 ? 0.52 - (t - 0.1) * 0.7 : 0.24 - (t - 0.5) * 0.3, cb = t < 0.1 ? 0.35 : Math.max(0.02, 0.14 - t * 0.3);
          flames.add(x, y, z, s, rnd(i, b.seed + 5) * 6.28 + a * 0.6, 1, Math.max(0.06, cg), cb, Math.pow(1 - t, 1.3) * 0.5, i & 3);
        }
        if (a < 1.6) lightsWanted.push([b.x, b.y + 3, b.z, 160 * k * (1 - a / 1.6), 0xff7a2e]);
        // the smoke: thrown out with the fire, still burning inside, then a dark column that rises and
        // spreads for about 8 s
        const m = Math.round((19 + 27 * k) * detail);
        for (let i = 0; i < m; i++) {
          const first = i % 3 === 0, tb = first ? 0.03 : 0.1 + 1.6 * rnd(i, b.seed + 9), age = a - tb, life = (first ? 2.2 : 5.5) + 2.5 * rnd(i, b.seed + 10);
          if (age < 0 || age > life) continue;
          const t = age / life, r1 = rnd(i, b.seed + 11), r2 = rnd(i, b.seed + 12), th = r1 * 6.283, out = (first ? 2.6 : 1) * (0.5 + r2) * 2 * k * (1 - Math.exp(-age * 2.4));
          const x = b.x + Math.cos(th) * out + age * 0.9, z = b.z + Math.sin(th) * out + age * 0.4, y = b.y + (first ? 0.8 : 1.4) + age * (2 + 1.7 * rnd(i, b.seed + 13)) * (1 - 0.3 * t) + (first ? r2 * out * 0.7 : 0);
          const g = 0.07 + 0.1 * t, hot = Math.max(0, 1.15 - age * (first ? 1.1 : 1.5) - tb * 0.45);
          smoke.add(x, y, z, (2 + 2.6 * r2) * (0.6 + 0.6 * k) * (0.55 + 0.45 * Math.min(1, age * 4) + t * 2.2), r2 * 6.28 + age * 0.15 * (r1 - 0.5), g * TINT[0], g * 0.95 * TINT[1], g * 0.92 * TINT[2], 0.8 * Math.min(1, age * 12) * Math.pow(1 - t, 0.8), i & 3, hot);
        }
        // dust driven out along the ground
        const nd = a < 2.4 ? Math.round((14 + 20 * k) * detail) : 0;
        for (let i = 0; i < nd; i++) {
          const life = 1.2 + 1.2 * rnd(i, b.seed + 21);
          if (a > life) continue;
          const t = a / life, th = (i + rnd(i, b.seed + 22)) / nd * 6.283, d = b.r * (0.35 + 0.35 * rnd(i, b.seed + 23)) * (1 - Math.exp(-a * 3.5)), g = 0.5;
          smoke.add(b.x + Math.cos(th) * d, b.floor + 0.5 + a * 0.5, b.z + Math.sin(th) * d, (1.2 + 1.2 * rnd(i, b.seed + 24)) * (0.6 + 0.5 * k) * (1 + 1.8 * t), th * 3, g * TINT[0], g * 0.92 * TINT[1], g * 0.82 * TINT[2], 0.42 * Math.min(1, a * 10) * (1 - t), i & 3);
        }
        // burning bits thrown clear, each trailing smoke
        const nb = a < 3.2 ? Math.round((4 + 9 * k) * detail) : 0;
        for (let i = 0; i < nb; i++) {
          const burn = 1 - a / (1.8 + 1.3 * rnd(i, b.seed + 34));
          for (let j = 0; j < 9; j++) {
            const at = a - j * 0.055;
            if (at < 0.02) break;
            const q = bitAt(b, i, at), o = j / 9;
            if (j < 4 && burn > 0) flames.add(q[0], q[1] + j * 0.04, q[2], (0.75 - 0.4 * o) * (0.6 + 0.4 * k), i + j, 1, 0.6 - 0.5 * o, 0.2 - 0.2 * o, 0.75 * Math.min(1, burn * 2) * (1 - o), (i + j) & 3);
            if (j > 1 && a < 2.4) smoke.add(q[0], q[1] + j * 0.06, q[2], 0.45 + 1.1 * o, i * 2 + j, 0.12, 0.11, 0.11, 0.42 * (1 - o) * (1 - a / 2.4), (i + j) & 3, j < 4 ? 0.4 : 0);
          }
        }
      }
      // the shockwave rings
      for (const m of rings) {
        if (!m.visible) continue;
        const u = m.userData, a = now - u.t0;
        if (a > 0.7) { m.visible = false; continue; }
        const rr = u.r * 1.15 * (1 - Math.exp(-a * 6));
        m.scale.set(rr, 1, rr); m.position.set(u.x, u.y, u.z); m.material.opacity = 0.45 * (1 - a / 0.7);
      }
      // burning wrecks
      for (const f of fires) {
        const L = f.level, w = f.size, sd = f.seed;
        // flames: a continuous stream (birth n / rate), each a short life
        const rate = 46 * Math.max(0.5, detail), life = 0.65;
        for (let n = Math.floor((now - life) * rate); n <= Math.floor(now * rate); n++) {
          const tb = n / rate, age = now - tb;
          if (age < 0 || age > life || rnd(n, sd) > 0.35 + 0.65 * L) continue;
          const a = age / life, r1 = rnd(n, sd + 1), r2 = rnd(n, sd + 2), r3 = rnd(n, sd + 3);
          const x = f.x + (r1 - 0.5) * w + age * 0.5, z = f.z + (r2 - 0.5) * w * 0.6 + age * 0.25, y = f.y + age * (1.4 + r3) * (0.7 + 0.5 * L);
          const s = (0.55 + 0.7 * r3) * (0.6 + 0.6 * L) * (w / 1.6) * (a < 0.25 ? 0.6 + 1.6 * a : 1.0 - 0.7 * (a - 0.25));
          flames.add(x, y, z, s, r1 * 6.28 + age * 2, 1, Math.max(0.1, 0.75 - a * 0.8), Math.max(0, 0.3 - a), (a < 0.1 ? a / 0.1 : 1 - (a - 0.1) / 0.9) * 0.62 * (0.5 + 0.5 * L), n & 3);
          if (r1 > 0.97 && age < dt) embers.jet(x, y + 0.4, z, 1, 'ember', 0.7, 2.6, 0.3, 1.2);
        }
        const rs = 9, lifeS = 4.5;
        for (let n = Math.floor((now - lifeS) * rs); n <= Math.floor(now * rs); n++) {
          const tb = n / rs, age = now - tb;
          if (age < 0 || age > lifeS) continue;
          const a = age / lifeS, r1 = rnd(n, sd + 21), r2 = rnd(n, sd + 22);
          const g = 0.06 + 0.08 * a;
          smoke.add(f.x + (r1 - 0.5) * w + age * 0.8, f.y + 1 + age * (1.6 + r2), f.z + (r2 - 0.5) * w + age * 0.35, (0.9 + 0.6 * r1) * (w / 1.6) * (1 + a * 3), r2 * 6.28, g, g, g, 0.65 * Math.sin(Math.PI * Math.min(1, a * 1.1 + 0.05)) * (0.4 + 0.6 * L), n & 3, Math.max(0, 0.6 - age * 1.2) * L);
        }
        lightsWanted.push([f.x, f.y + 1.2, f.z, 25 * L * (w / 1.6) * (0.8 + 0.2 * Math.sin(now * 17 + sd)), 0xff7a2e]);
      }
      // manhole steam: slow white puffs
      for (const v of vents) {
        const rs = 3, lifeS = 4;
        for (let n = Math.floor((now - lifeS) * rs); n <= Math.floor(now * rs); n++) {
          const age = now - n / rs; if (age < 0 || age > lifeS) continue;
          const a = age / lifeS, r1 = rnd(n, v.seed), r2 = rnd(n, v.seed + 1);
          smoke.add(v.x + (r1 - 0.5) * 0.6 + age * 0.5, level.terrain(v.x, v.z) + 0.2 + age * 0.7, v.z + (r2 - 0.5) * 0.6 + age * 0.2, 0.8 + a * 2.5, r2 * 6.28, 0.75 * TINT[0], 0.74 * TINT[1], 0.78 * TINT[2], 0.24 * Math.sin(Math.PI * a), n & 3);
        }
      }
      // headlights and tail lights
      for (const v of traffic) {
        const c = Math.cos(v.h), s = Math.sin(v.h), fx = v.len / 2, w = v.wid / 2 - 0.3, y = v.y + (v.heavy ? 0.85 : 0.68);
        for (const side of [-1, 1]) {
          glows.add(v.x + c * (fx + 0.05) - s * side * w, y, v.z + s * (fx + 0.05) + c * side * w, 0.9, 0, 1, 0.92, 0.75, 0.55);
          glows.add(v.x - c * (fx + 0.05) - s * side * w, y + 0.1, v.z - s * (fx + 0.05) + c * side * w, 0.55, 0, 1, 0.12, 0.08, 0.6);
        }
      }
      // pickups: spinning and bobbing
      pickMeshes.forEach((g, i) => {
        g.visible = !taken.has(i);
        if (!g.visible) return;
        g.rotation.y = now * 2.2; const p = level.pickups[i];
        g.position.y = level.groundAt(p.x, p.z).h + p.y + 0.15 * Math.sin(now * 3 + i);
        glows.add(g.position.x, g.position.y, g.position.z, 3.4, 0, p.kind === 'cash' ? 0.4 : 0.6, p.kind === 'cash' ? 1 : 0.5, p.kind === 'cash' ? 0.5 : 1, 0.35);
      });
      loose.step(dt, smoke, flames);
      smoke.end(); flames.end(); glows.end();
      embers.update(dt);
      embers.setScale(renderer.domElement.height / (2 * Math.tan(camera.fov * Math.PI / 360)));
      // the pool of lights: the brightest wanted
      lightsWanted.sort((a, b) => b[3] - a[3]);
      pool.forEach((L, i) => {
        const w = lightsWanted[i];
        if (!w) { L.intensity = 0; return; }
        L.position.set(w[0], w[1], w[2]); L.intensity = w[3]; L.color.setHex(w[4]);
      });
      shk.amp *= Math.exp(-dt * 2.2); shk.t += dt;
    }

    // the buildings occlude the glow
    R.scene.traverse((o) => { if (o.isMesh && o.parent && o.parent !== scene && !o.isInstancedMesh && o.material && o.material.customProgramCacheKey && /facade/.test(o.material.customProgramCacheKey())) o.userData.occluder = true; });

    // draw the frame: shake, the scene, the glow
    const useBloom = !touch && !opts.noBloom;
    function render() {
      let shaken = false;
      if (shk.amp > 0.01) {
        const a = shk.amp * 0.12;
        shk.off.set(a * wob(shk.t, 0), 0.6 * a * wob(shk.t, 1.3), a * wob(shk.t, 2.9));
        shk.roll = 0.02 * shk.amp * wob(shk.t, 4.4);
        camera.position.add(shk.off); camera.rotateZ(shk.roll); camera.updateMatrixWorld();
        shaken = true;
      }
      FX.listen(camera.position, camera.getWorldDirection(new T.Vector3()), camera.up);
      R.render(useBloom);   // the scene once: into the finishing pass, or straight to the page without it
      if (shaken) { camera.rotateZ(-shk.roll); camera.position.sub(shk.off); camera.updateMatrixWorld(); }
    }

    // once at load: every effect drawn (some drivers compile a shader only at its first draw)
    function warm() {
      const was = now;
      blast(camera.position.x + 30, 1, camera.position.z, 10, 0.5); embers.spawn(camera.position.x + 30, 1, camera.position.z, 4, 'dust');
      marks.lay(0, camera.position.x, 0, camera.position.z, 0.2, 1); marks.lay(0, camera.position.x + 1, 0, camera.position.z, 0.2, 1);
      update(0.05, [{ x: camera.position.x + 30, y: 1, z: camera.position.z, level: 1, size: 1.6, seed: 1 }], [{ x: 0, z: 0, y: 0, h: 0, len: 4.8, wid: 1.9 }], new Set());
      const culled = [];
      scene.traverse((o) => { if (o.frustumCulled && (o.isMesh || o.isPoints)) { o.frustumCulled = false; culled.push(o); } });
      renderer.compile(scene, camera);
      render();
      for (const o of culled) o.frustumCulled = true;
      reset(); now = was;
    }
    // back to the start of an attempt (keep: for its replay, the marks on the road stay)
    function reset(keep) {
      if (!keep) marks.clear();
      loose.clear();
      blasts.length = 0;
      for (const s of scorches) { group.remove(s); s.geometry.dispose(); s.material.dispose(); }
      scorches.length = 0;
      for (const m of rings) m.visible = false;
      embers.clear(); smoke.hide(); flames.hide(); glows.hide();
      for (const L of pool) L.intensity = 0;
      shk.amp = 0;
    }

    return { prepareHeavy, patchCars, drawHeavy, dentCar, endHeavy, blast, shake, update, render, warm, reset, embers, marks, puff, dust, pool, heavy, get detail() { return detail; }, set detail(d) { detail = embers.detail = d; }, get now() { return now; } };
  }

  return { create, DUSK, PAINTS, BUS_PAINTS };
})();
