/* The finishing touches on every frame, shared by the simulator (scene.js) and the games
 * (race/render.js): ambient occlusion, reflections on wet streets, motion blur, bloom and the grade.
 *
 * The scene is drawn into an off-screen picture (half-float, 4x antialiased) with the very shaders the
 * canvas would get: each material still applies the tone curve and gives display (sRGB) values.
 * isXRRenderTarget is what makes three.js do that. So
 * - drawing straight to the canvas (a slow device, a phone) looks the same but for these touches, and
 *   changing over compiles nothing;
 * - the raw shaders that give display values (sky, fire, smoke) need no second version, and what is
 *   transparent mixes as it does on the canvas.
 * Where real light is needed (the bloom, the reflections), LIGHT below undoes the tone curve.
 *
 * create(renderer, { grade, wetMap, wet }) -> { draw(scene, camera, o), dispose() }
 *   grade: { contrast, saturation, shadows: [r, g, b], lights: [r, g, b], vignette } (all optional)
 *   wet, wetMap: how wet the ground is (0..1) and a tiling texture of where the puddles lie (red
 *     channel; WET_UV gives its coordinates from the world position, for the road's own shader)
 *   o: { rich: ambient occlusion, reflections and motion blur too (else only the bloom and the grade);
 *     motion: null or { prev (last frame's view-projection matrix), boxes: [Matrix4 world -> a car's
 *     box (-1..1)], moves: [Vector3 how far that car moved], n, boost (0..1) } }
 *
 * cloudy(renderer, ...) puts clouds over a sky dome's shader.
 *
 * Layer 3 is the glow layer: what's on it adds to the bloom, hidden where the scene is in front.
 */
const Post = (() => {
  'use strict';
  const T = THREE;
  const MAX_BOXES = 8;
  const WET_UV = 'vec2 wetUv(vec2 p) { return p * 0.043; }\n';
  // display values <-> light: the sRGB curve and three.js's ACES curve (tonemapping_pars_fragment)
  const LIGHT = `
uniform float exposure;
const mat3 ACES_IN = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
const mat3 ACES_OUT = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
vec3 toLight(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  c = mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, step(c, vec3(0.04045)));
  vec3 y = clamp(inverse(ACES_OUT) * c, 0.0, 0.99);
  vec3 a = 1.0 - 0.983729 * y, b = 0.0245786 - 0.4329510 * y, k = -(0.000090537 + 0.238081 * y);
  return max(inverse(ACES_IN) * ((-b + sqrt(b * b - 4.0 * a * k)) / (2.0 * a)), 0.0) * 0.6 / exposure;
}
vec3 toDisplay(vec3 c) {
  c = ACES_IN * (c * exposure / 0.6);
  c = clamp(ACES_OUT * ((c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081)), 0.0, 1.0);
  return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, step(c, vec3(0.0031308)));
}`;
  // positions in view space from the depth buffer; proj: the projection's [0], [5], [10], [14]
  const DEPTH = `
uniform sampler2D depth; uniform vec4 proj;
float viewZ(float d) { return -proj.w / (2.0 * d - 1.0 + proj.z); }
vec3 viewAt(vec2 uv) { float z = viewZ(textureLod(depth, uv, 0.0).r); return vec3((uv * 2.0 - 1.0) * -z / proj.xy, z); }
// the surface's normal from the neighbours' positions, on whichever side is the same surface
vec3 normalAt(vec2 uv, vec3 P, vec2 px) {
  vec3 r = viewAt(uv + vec2(px.x, 0.0)) - P, l = P - viewAt(uv - vec2(px.x, 0.0)), u = viewAt(uv + vec2(0.0, px.y)) - P, d = P - viewAt(uv - vec2(0.0, px.y));
  return normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
}
float dither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }`;
  const VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

  // ambient occlusion: how much of the sky above a point the surfaces within RADIUS of it hide (eight
  // samples on a turned spiral); fades out by 80 m. Gives (openness, distance)
  const AO = `${DEPTH}
uniform vec2 px; varying vec2 vUv;
void main() {
  float d0 = texture2D(depth, vUv).r;
  vec3 P = viewAt(vUv);
  if (d0 >= 1.0 || P.z < -80.0) { gl_FragColor = vec4(1.0, -P.z, 0.0, 1.0); return; }
  vec3 N = normalAt(vUv, P, px);
  const float RADIUS = 1.1;
  float reach = min(RADIUS * proj.y * 0.5 / -P.z, 0.16), turn = 6.2832 * dither(gl_FragCoord.xy), sum = 0.0;
  for (int i = 0; i < 8; i++) {
    float f = (float(i) + 0.5) / 8.0, a = turn + f * 13.2;
    vec3 v = viewAt(vUv + vec2(cos(a) * px.x / px.y, sin(a)) * f * reach) - P;
    float vv = dot(v, v);
    sum += max(1.0 - vv / (RADIUS * RADIUS), 0.0) * max(dot(v, N) - 0.0015 * -P.z - 0.012, 0.0) / sqrt(vv + 0.0004);
  }
  float open = clamp(1.0 - 2.1 * sum / 8.0, 0.0, 1.0);
  gl_FragColor = vec4(mix(open, 1.0, smoothstep(35.0, 80.0, -P.z)), -P.z, 0.0, 1.0);
}`;
  // the spiral's grain averaged out over its 4 x 4 pixel pattern, not across edges
  const AO_BLUR = `
uniform sampler2D src; uniform vec2 px; varying vec2 vUv;
void main() {
  vec2 c = texture2D(src, vUv).rg; float sum = 0.0, n = 0.0;
  for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
    vec2 s = texture2D(src, vUv + (vec2(float(i), float(j)) - 1.5) * px).rg;
    float w = max(0.001, 1.0 - abs(s.g - c.g) / (0.02 * c.g + 0.05));
    sum += s.r * w; n += w;
  }
  gl_FragColor = vec4(sum / n, c.g, 0.0, 1.0);
}`;
  // what a wet, level surface mirrors: a ray marched through the depth buffer in growing steps, then
  // closed in on. Gives light times its weight, and the weight (Fresnel's, times how wet it is here)
  const MIRROR = `${LIGHT}${DEPTH}${WET_UV}
uniform sampler2D src, wetMap; uniform vec2 px; uniform float wet; uniform mat4 toWorld; varying vec2 vUv;
vec2 project(vec3 p) { return p.xy * proj.xy / -p.z * 0.5 + 0.5; }
void main() {
  gl_FragColor = vec4(0.0);
  if (texture2D(depth, vUv).r >= 1.0) return;
  vec3 P = viewAt(vUv);
  if (P.z < -160.0) return;
  vec3 N = normalAt(vUv, P, px), up = (toWorld * vec4(N, 0.0)).xyz;
  if (up.y < 0.95) return;
  vec3 V = normalize(P), W = (toWorld * vec4(P, 1.0)).xyz;
  float puddle = texture2D(wetMap, wetUv(W.xz)).r, damp = wet * mix(0.3, 1.0, puddle) * smoothstep(0.95, 0.985, up.y);
  float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(-V, N), 0.0), 5.0), weight = damp * fresnel * (1.0 - smoothstep(110.0, 160.0, -P.z));
  if (weight < 0.004) return;
  vec3 R = reflect(V, N);
  if (R.z > 0.5) return;   // back past the camera: nothing on screen to mirror
  float t = 0.25, dt = 0.25, tHit = -1.0, jit = dither(gl_FragCoord.xy);
  P += N * 0.02 * (1.0 + 0.05 * -P.z);
  t += dt * jit;
  vec2 uv = vUv;
  for (int i = 0; i < 26; i++) {
    vec3 Q = P + R * t;
    if (Q.z > -0.1) return;
    vec2 q = project(Q);
    if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) break;
    uv = q;
    float gap = viewZ(textureLod(depth, q, 0.0).r) - Q.z;   // > 0: the ray is behind what's there
    if (gap > 0.0 && gap < 0.4 + dt * 1.5) { tHit = t; break; }
    t += dt; dt *= 1.27;
  }
  if (tHit > 0.0) {
    float a = tHit - dt, b = tHit;
    for (int i = 0; i < 4; i++) { float m = 0.5 * (a + b); vec3 Q = P + R * m; if (viewZ(textureLod(depth, project(Q), 0.0).r) > Q.z) b = m; else a = m; }
    uv = project(P + R * b);
  } else if (texture2D(depth, uv).r < 1.0) return;   // no hit: only the sky will do
  float edge = smoothstep(0.0, 0.08, uv.x) * smoothstep(1.0, 0.92, uv.x) * smoothstep(1.0, 0.86, uv.y);
  // the rougher the wet, the longer the streak
  float blur = mix(0.03, 0.006, puddle);
  vec3 c = vec3(0.0);
  for (int i = 0; i < 5; i++) c += min(toLight(textureLod(src, uv + vec2(0.0, blur * (float(i) - 2.0 + 0.5 * (jit - 0.5))), 0.0).rgb), 6.0);
  weight *= edge;
  gl_FragColor = vec4(c / 5.0 * weight, weight);
}`;
  const MIRROR_BLUR = `
uniform sampler2D src; uniform vec2 px; varying vec2 vUv;
void main() { vec4 s = vec4(0.0); for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) s += texture2D(src, vUv + (vec2(float(i), float(j)) - 1.5) * px * vec2(0.9, 1.3)); gl_FragColor = s / 16.0; }`;
  // the scene with its occlusion and reflections
  const COMBINE = `${LIGHT}${DEPTH}
uniform sampler2D src, ao, mirror; uniform vec2 aoSize; uniform float wet; varying vec2 vUv;
void main() {
  vec3 c = texture2D(src, vUv).rgb;
  float d = texture2D(depth, vUv).r;
  if (d < 1.0) {
    // the four nearest half-size samples, by how near their distance is to this pixel's
    float z = -viewZ(d), sum = 0.0, n = 0.0;
    vec2 g = vUv * aoSize - 0.5, f = fract(g), b = (floor(g) + 0.5) / aoSize;
    for (int i = 0; i < 2; i++) for (int j = 0; j < 2; j++) {
      vec2 k = vec2(float(i), float(j)), s = texture2D(ao, b + k / aoSize).rg, w2 = mix(1.0 - f, f, k);
      float w = (w2.x * w2.y + 0.001) / (0.01 + abs(s.g - z) / z);
      sum += s.r * w; n += w;
    }
    // (in display values, about the square root of the light's; hardly at all on what is bright itself)
    c *= mix(pow(sum / n, 0.6), 1.0, smoothstep(0.75, 1.0, max(c.r, max(c.g, c.b))));
    if (wet > 0.0) { vec4 m = texture2D(mirror, vUv); if (m.a > 0.002) c = toDisplay(toLight(c) * (1.0 - 0.45 * m.a) + m.rgb); }   // (less taken away than Fresnel would: smoke in front of the road is in c too)
  }
  gl_FragColor = vec4(c, 1.0);
}`;
  // what blooms: the light over a threshold, and the glow layer as it is
  const BRIGHT = `${LIGHT}
uniform sampler2D src, glow; uniform vec2 px; uniform float threshold; varying vec2 vUv;
vec3 over(vec2 uv) {
  vec3 c = toLight(texture2D(src, uv).rgb); float l = max(c.r, max(c.g, c.b));
  return min(c, 8.0) * max(l - threshold, 0.0) / (l + 1.0);
}
void main() {
  vec3 b = 0.25 * (over(vUv + px * vec2(-0.5, -0.5)) + over(vUv + px * vec2(0.5, -0.5)) + over(vUv + px * vec2(-0.5, 0.5)) + over(vUv + px * vec2(0.5, 0.5)));
  gl_FragColor = vec4(texture2D(glow, vUv).rgb + 0.16 * b, 1.0);
}`;
  const DOWN = `uniform sampler2D src; uniform vec2 px; varying vec2 vUv;
void main() { gl_FragColor = (4.0 * texture2D(src, vUv) + texture2D(src, vUv - px) + texture2D(src, vUv + px)
  + texture2D(src, vUv + vec2(px.x, -px.y)) + texture2D(src, vUv - vec2(px.x, -px.y))) / 8.0; }`;
  const UP = `uniform sampler2D src; uniform vec2 px; varying vec2 vUv;
void main() { vec2 t = px;
  vec4 s = texture2D(src, vUv + vec2(-2.0 * t.x, 0.0)) + texture2D(src, vUv + vec2(2.0 * t.x, 0.0)) + texture2D(src, vUv + vec2(0.0, 2.0 * t.y)) + texture2D(src, vUv + vec2(0.0, -2.0 * t.y))
    + 2.0 * (texture2D(src, vUv + vec2(-t.x, t.y)) + texture2D(src, vUv + t) + texture2D(src, vUv + vec2(t.x, -t.y)) + texture2D(src, vUv - t));
  gl_FragColor = vec4(s.rgb / 12.0, 1.0); }`;
  // the frame on the canvas: motion blur along how far each point moved on screen since the last frame
  // (the world by the camera's movement, the cars by their own too), the bloom, the grade
  const FINAL = `
uniform sampler2D src, bloom, depth; uniform vec2 size;
uniform float contrast, saturation, vignette, boost; uniform vec3 shadows, lights;
varying vec2 vUv;
#ifdef MOTION
uniform mat4 toWorldClip, prev, boxes[${MAX_BOXES}]; uniform vec3 moves[${MAX_BOXES}]; uniform int nBoxes; uniform vec2 depthAB;
float dist(vec2 uv) { return depthAB.y / (2.0 * textureLod(depth, uv, 0.0).r - 1.0 + depthAB.x); }
vec2 velocity(vec2 uv) {
  vec4 w = toWorldClip * vec4(vec3(uv, texture2D(depth, uv).r) * 2.0 - 1.0, 1.0); w /= w.w;
  for (int i = 0; i < ${MAX_BOXES}; i++) {
    if (i >= nBoxes) break;
    vec3 q = abs((boxes[i] * w).xyz);
    if (max(q.x, max(q.y, q.z)) < 1.0) { w.xyz -= moves[i]; break; }
  }
  vec4 p = prev * w;
  return p.w < 0.05 ? vec2(0.0) : uv - (p.xy / p.w * 0.5 + 0.5);
}
#endif
float dither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 mid = vUv - 0.5; float r2 = dot(mid, mid), grain = dither(gl_FragCoord.xy);
  vec3 c = texture2D(src, vUv).rgb;
#ifdef MOTION
  vec2 v = velocity(vUv) * (0.5 + 0.35 * boost);   // the shutter: open half the frame, longer boosting
  float len = length(v * vec2(size.x / size.y, 1.0));
  if (len * size.y > 1.0) {
    v *= min(1.0, 0.05 / len);
    float z = dist(vUv), n = 1.0;
    for (int i = 0; i < 7; i++) {
      vec2 q = vUv + v * ((float(i) + grain) / 7.0 - 0.5);
      if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0 || dist(q) < 0.8 * z) continue;   // (what's in front, the player's car above all, doesn't smear)
      c += textureLod(src, q, 0.0).rgb; n += 1.0;
    }
    c /= n;
  }
#endif
  c = min(c, 1.0);
  c += min(0.7 * texture2D(bloom, vUv).rgb, 1.0) * (1.0 - c);   // (over what's left up to white, so a flame keeps its shape)
  c = mix(c, c * c * (3.0 - 2.0 * c), contrast);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, saturation) * mix(shadows, lights, smoothstep(0.0, 0.8, l));
  c *= 1.0 - (vignette + 0.25 * boost) * smoothstep(0.12, 0.62, r2);
  gl_FragColor = vec4(c + (grain - 0.5) / 255.0, 1.0);
}`;

  // -> { draw, compile, dispose }, or null where the graphics can't draw into the high-range pictures it needs
  // (the caller then draws the scene straight to the canvas)
  function create(renderer, opts = {}) {
    if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) return null;
    const g = Object.assign({ contrast: 0, saturation: 1, shadows: [1, 1, 1], lights: [1, 1, 1], vignette: 0 }, opts.grade);
    const wet = opts.wetMap ? opts.wet || 0 : 0;
    const quad = new T.Mesh(new T.PlaneGeometry(2, 2)), flat = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    quad.frustumCulled = false;
    // uniforms shared by every pass
    const U = { exposure: { value: 1 }, depth: { value: null }, proj: { value: new T.Vector4() }, toWorld: { value: null }, wet: { value: wet }, wetMap: { value: opts.wetMap || null } };
    const mat = (fs, uniforms, more) => new T.ShaderMaterial(Object.assign({ vertexShader: VS, fragmentShader: fs, depthTest: false, depthWrite: false, toneMapped: false, blending: T.NoBlending,
      uniforms: Object.assign({ src: { value: null }, px: { value: new T.Vector2() } }, U, uniforms) }, more));
    const F = { bloom: { value: null }, size: { value: new T.Vector2() }, contrast: { value: g.contrast }, saturation: { value: g.saturation }, vignette: { value: g.vignette }, boost: { value: 0 },
      shadows: { value: new T.Vector3(...g.shadows) }, lights: { value: new T.Vector3(...g.lights) } };
    const MO = { toWorldClip: { value: new T.Matrix4() }, prev: { value: new T.Matrix4() }, nBoxes: { value: 0 }, depthAB: { value: new T.Vector2() },
      boxes: { value: Array.from({ length: MAX_BOXES }, () => new T.Matrix4()) }, moves: { value: Array.from({ length: MAX_BOXES }, () => new T.Vector3()) } };
    const M = {
      ao: mat(AO), aoBlur: mat(AO_BLUR), mirror: mat(MIRROR), mirrorBlur: mat(MIRROR_BLUR),
      combine: mat(COMBINE, { ao: { value: null }, mirror: { value: null }, aoSize: { value: new T.Vector2() } }),
      bright: mat(BRIGHT, { glow: { value: null }, threshold: { value: opts.threshold || 1.1 } }), down: mat(DOWN), up: mat(UP, null, { blending: T.AdditiveBlending, transparent: true }),
      final: mat(FINAL, F), finalMotion: mat(FINAL, Object.assign({}, F, MO), { defines: { MOTION: 1 } }),
    };
    let S = null;   // the off-screen pictures, for one size
    const half = (w, h, more) => new T.WebGLRenderTarget(w, h, Object.assign({ type: T.HalfFloatType, depthBuffer: false }, more));
    function sized(w, h) {
      if (S && S.w === w && S.h === h) return S;
      free();
      const depth = new T.DepthTexture(w, h);
      S = { w, h, scene: half(w, h, { type: 'UNSIGNED_INT_2_10_10_10_REV', internalFormat: 'RGB10_A2', depthBuffer: true, depthTexture: depth, samples: 4, colorSpace: T.SRGBColorSpace }), glow: half(w, h, { depthBuffer: true, depthTexture: depth }), levels: [], rich: null };
      S.scene.isXRRenderTarget = true;   // the canvas's tone curve and colours, see above
      for (let lw = w >> 1, lh = h >> 1; lw >= 8 && lh >= 8 && S.levels.length < 6; lw >>= 1, lh >>= 1) S.levels.push(half(lw, lh));
      return S;
    }
    // the half-size pictures (at most 720 wide) for the occlusion and the reflections, when first wanted
    function rich(S) {
      if (S.rich) return S.rich;
      const k = Math.min(0.5, 720 / S.w), w = Math.max(8, Math.round(S.w * k)), h = Math.max(8, Math.round(S.h * k)), rg = { format: T.RGFormat, minFilter: T.NearestFilter, magFilter: T.NearestFilter };
      return (S.rich = { ao: half(w, h, rg), ao2: half(w, h, rg), mirror: wet ? half(w, h) : null, mirror2: wet ? half(w, h) : null, all: half(S.w, S.h) });
    }
    function free() {
      if (!S) return;
      for (const t of [S.scene, S.glow, ...S.levels, ...Object.values(S.rich || {})]) if (t) t.dispose();
      S = null;
    }
    // one full-picture pass: material m reading src into dst (null: the canvas)
    function pass(m, src, dst) {
      if (src) { m.uniforms.src.value = src.texture; m.uniforms.px.value.set(1 / src.width, 1 / src.height); }
      quad.material = m;
      renderer.setRenderTarget(dst);
      renderer.render(quad, flat);
    }
    const buf = new T.Vector2(), clear = new T.Color();

    function draw(scene, camera, o = {}) {
      renderer.getDrawingBufferSize(buf);
      if (Math.min(buf.x, buf.y) < 16) return;   // a view folded away: too small for the bloom's first picture
      const S = sized(buf.x, buf.y), e = camera.projectionMatrix.elements;
      U.exposure.value = renderer.toneMappingExposure; U.depth.value = S.scene.depthTexture;
      U.proj.value.set(e[0], e[5], e[10], e[14]); U.toWorld.value = camera.matrixWorld;
      renderer.setRenderTarget(S.scene);
      renderer.render(scene, camera);

      // the glow layer, over the scene's own depth. The depth is moved a hair (0.2 %) nearer, so a lamp
      // that is in the scene too isn't hidden by itself
      const autoClear = renderer.autoClear, shadows = renderer.shadowMap.autoUpdate, mask = camera.layers.mask, bg = scene.background, fog = scene.fog, alpha = renderer.getClearAlpha(), e14 = e[14];
      renderer.getClearColor(clear);
      renderer.autoClear = false; renderer.shadowMap.autoUpdate = false; scene.background = null; scene.fog = null;
      renderer.setRenderTarget(S.glow); renderer.setClearColor(0x000000, 1); renderer.clear(true, false, false);
      camera.layers.set(3); e[14] = e14 * 1.002;
      renderer.render(scene, camera);
      camera.layers.mask = mask; e[14] = e14; scene.background = bg; scene.fog = fog;

      let frame = S.scene;
      if (o.rich) {
        const R = rich(S), C = M.combine.uniforms;
        pass(M.ao, S.scene, R.ao);
        pass(M.aoBlur, R.ao, R.ao2);
        if (wet) { pass(M.mirror, S.scene, R.mirror); pass(M.mirrorBlur, R.mirror, R.mirror2); C.mirror.value = R.mirror2.texture; }
        C.ao.value = R.ao2.texture; C.aoSize.value.set(R.ao2.width, R.ao2.height);
        pass(M.combine, S.scene, R.all);
        frame = R.all;
      }
      // the bloom: down a chain of ever smaller pictures and back up, each added to the next
      M.bright.uniforms.glow.value = S.glow.texture;
      pass(M.bright, frame, S.levels[0]);
      for (let i = 1; i < S.levels.length; i++) pass(M.down, S.levels[i - 1], S.levels[i]);
      for (let i = S.levels.length - 1; i > 0; i--) pass(M.up, S.levels[i], S.levels[i - 1]);

      const mo = o.rich && o.motion, last = mo ? M.finalMotion : M.final;
      F.bloom.value = S.levels[0].texture; F.size.value.set(S.w, S.h); F.boost.value = mo ? mo.boost || 0 : 0;
      if (mo) {
        MO.toWorldClip.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse); MO.prev.value.copy(mo.prev); MO.depthAB.value.set(e[10], e[14]);
        const n = MO.nBoxes.value = Math.min(MAX_BOXES, mo.n);
        for (let i = 0; i < n; i++) { MO.boxes.value[i].copy(mo.boxes[i]); MO.moves.value[i].copy(mo.moves[i]); }
      }
      pass(last, frame, null);
      renderer.setClearColor(clear, alpha); renderer.autoClear = autoClear; renderer.shadowMap.autoUpdate = shadows;
    }
    // the passes' shaders, made ahead of the first frame that needs each
    function compile() {
      const t = half(4, 4);
      for (const k in M) { quad.material = M[k]; renderer.setRenderTarget(k === 'final' || k === 'finalMotion' ? null : t); renderer.compile(quad, flat); }
      renderer.setRenderTarget(null); t.dispose();
    }
    return { draw, compile, dispose: free };
  }

  // ---------------------------------------------------------------- clouds
  // Drawn once, into a panorama: how thick they are (red) and how much of the sun gets through (green)
  const CLOUDS = `
uniform vec3 sunDir; varying vec2 vUv;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + 1.0), f.x), f.y); }
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 6; i++) { s += a * n2(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= 0.5; } return s; }
float thick(vec2 p) { return smoothstep(0.46, 0.78, fbm(p + 0.7 * vec2(fbm(p * 1.3 + 5.0), fbm(p * 1.3 + 11.0)))); }
void main() {
  float a = (vUv.x - 0.5) * 6.2831853, y = max(sin((vUv.y - 0.5) * 3.14159265), 0.0);
  vec2 p = vec2(cos(a), sin(a)) * sqrt(1.0 - y * y) / (y + 0.16) * 1.1;
  float d = thick(p), through = 1.0 - 0.8 * thick(p + normalize(sunDir.xz) * 0.22) - 0.25 * d;
  gl_FragColor = vec4(d * smoothstep(0.015, 0.14, y), clamp(through, 0.0, 1.0), 0.0, 1.0);
}`;
  // a sky dome's fragment shader (main(): display values from sunDir and vD) with clouds over it.
  // c: { sunDir, lit, shade: their colours (display values) in and out of the sun, amount: 0..1 }
  // -> { fragmentShader, uniforms }
  function cloudy(renderer, frag, c) {
    const t = new T.WebGLRenderTarget(2048, 1024, { depthBuffer: false, wrapS: T.RepeatWrapping });
    const quad = new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({ vertexShader: VS, fragmentShader: CLOUDS, uniforms: { sunDir: { value: c.sunDir } }, depthTest: false, depthWrite: false, toneMapped: false }));
    quad.frustumCulled = false;
    renderer.setRenderTarget(t); renderer.render(quad, new T.OrthographicCamera(-1, 1, 1, -1, 0, 1)); renderer.setRenderTarget(null);
    quad.geometry.dispose(); quad.material.dispose();
    return {
      uniforms: { sunDir: { value: c.sunDir }, clouds: { value: t.texture }, lit: { value: new T.Vector3(...c.lit) }, shade: { value: new T.Vector3(...c.shade) }, amount: { value: c.amount } },
      fragmentShader: frag.replace('void main()', 'void sky()') + `
uniform sampler2D clouds; uniform vec3 lit, shade; uniform float amount;
void main() {
  sky();
  vec3 d = normalize(vD);
  vec2 k = textureLod(clouds, vec2(atan(d.z, d.x) / 6.2831853 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.14159265 + 0.5), 0.0).rg;
  float near = pow(max(dot(d, sunDir), 0.0), 6.0);   // brighter round the sun
  gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(shade, lit * (1.0 + 0.5 * near), k.g), k.r * amount);
}`,
    };
  }

  return { create, cloudy, LIGHT, WET_UV, MAX_BOXES };
})();
