/* The garage's rigs drawn: the motorcycle, the drone and the tank (models from tools/build-rig.py).
 *
 * RigModels.create(key, spec, renderer) -> a model with the calls the games make on a CarModels one:
 * setRigid(matrix, steer, spinDelta, UP, ZAXIS, st) places it (st, the drawing state: wheelie, and
 * car, the driving model, whose wheels the model's turn with; the rotors always turn); setPaint(hex) repaints the
 * paint; play(view, k, k2, s) shows a rigid crash frame (RaceRigs.crash: the hull and the pieces that
 * came off, blended between frames k and k2); clearDestruction() puts the pieces back; warm()
 * compiles its shaders. The model is one glTF node per part, with its origin at the part's pivot:
 * WHEEL_ spins about the axle, STEER_ turns about its axis, ROTOR_ spins, TURRET_ and GUN_ hold.
 * The motorcycle's rider (RIDER_) is one mesh, bound here to the joints of RaceRigs.RIDER (seat()), so
 * that it bends as the crash's jointed body does (the frames' limbs).
 *
 * Uses window.THREE and CarModels (its GLB parser and reflections).
 */
const RigModels = (() => {
  'use strict';
  const T = THREE;
  const Qa = new T.Quaternion(), Qb = new T.Quaternion(), Pv = new T.Vector3(), Sv = new T.Vector3(1, 1, 1), Ax = new T.Vector3(), M = new T.Matrix4(), Mw = new T.Matrix4();

  // ---------------------------------------------------------------- the rider: one mesh, bound to its joints
  const sm = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const V = (a) => new T.Vector3(a[0], a[1], a[2]), to = (a, b) => V(b).sub(V(a));
  // axes with y along y0, x as near x0 as that allows
  const basis = (x0, y0) => { const y = y0.clone().normalize(), x = x0.clone().addScaledVector(y, -x0.dot(y)).normalize(); return new T.Matrix4().makeBasis(x, y, new T.Vector3().crossVectors(x, y)); };
  /* seat(node, F, pivot): node's meshes (the rider, one surface per material) become skinned meshes on
   * F's joints (RaceRigs.RIDER), in the seated pose. Two steps, both from where each vertex is:
   * its weights: how much it follows each segment, blended across a band round each joint; and the legs
   * turned the right way round (the model has them back to front: F.seat.was), each vertex by its
   * weights. Vertices at the same place get the same weights and move together, whatever their
   * material, so nothing tears. Returns pose(a, b, s): the limbs' turns a and b (RaceRigs' limbs())
   * blended, or the seated pose without them. */
  function seat(node, F, pivot) {
    const S = F.seat, was = S.was, n = F.seg.length, FOOT = n, meshes = [];   // (FOOT, FOOT + 1: the feet, which the shanks carry once they're turned)
    node.traverse((o) => { if (o.isMesh) meshes.push(o); });
    // the surfaces joined up across the materials: each place once, and the edges between them
    const ids = new Map(), P = [], up = [], edges = [], find = (a) => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; };
    const at = meshes.map(({ geometry: { attributes: { position: p }, index: ix } }) => {
      const id = new Uint32Array(p.count);
      for (let i = 0; i < p.count; i++) {
        const v = [p.getX(i), p.getY(i), p.getZ(i)], k = v.map(x => Math.round(x * 2000)).join();
        if (!ids.has(k)) { ids.set(k, P.length); up.push(P.length); P.push(v.map((x, j) => x + pivot[j])); }
        id[i] = ids.get(k);
      }
      for (let i = 0; i < ix.count; i += 3) for (let k = 0; k < 3; k++) { const a = id[ix.getX(i + k)], b = id[ix.getX(i + (k + 1) % 3)]; up[find(a)] = find(b); edges.push([a, b]); }
      return id;
    });
    // each separate surface (the jacket, the trousers, the head, a shoe) and the box round it
    const box = {};
    P.forEach((p, i) => { const b = box[find(i)] || (box[find(i)] = [[9, 9, 9], [-9, -9, -9]]); for (let k = 0; k < 3; k++) { b[0][k] = Math.min(b[0][k], p[k]); b[1][k] = Math.max(b[1][k], p[k]); } });
    // which leg a place on the trousers is on (as the model has them the legs touch): the hem it's
    // nearer to, along the cloth
    const near = [-1, 1].map(s => P.map(p => p[1] < 0.6 && p[2] * s > 0.1 ? 0 : Infinity));
    for (const D of near) for (let more = true; more;) {
      more = false;
      for (const [a, b] of edges) {
        const d = Math.hypot(P[a][0] - P[b][0], P[a][1] - P[b][1], P[a][2] - P[b][2]);
        if (D[a] + d < D[b]) { D[b] = D[a] + d; more = true; } else if (D[b] + d < D[a]) { D[a] = D[b] + d; more = true; }
      }
    }
    const weights = P.map((p, i) => {
      const w = new Float32Array(n + 2), [lo, hi] = box[find(i)], v = V(p), along = (o, d) => v.clone().sub(V(o)).dot(d);
      if (hi[1] < 0.64 && hi[0] < -0.2) { w[FOOT + (p[2] < 0 ? 0 : 1)] = 1; return w; }   // shoes and socks
      if (lo[1] < 0.7) {   // the trousers: hips, knees
        const s = near[0][i] < near[1][i] ? 0 : 1, h = was.hip[s], k = was.knee[s], t = to(h, k).normalize(), c = to(k, was.ankle[s]).normalize(), far = along(h, t);
        const thigh = sm(0, 0.07, far), shank = far > 0.1 ? sm(-0.05, 0.05, along(k, t.clone().add(c).normalize())) : 0;
        w[0] = 1 - thigh; w[7 + 2 * s] = thigh * (1 - shank); w[8 + 2 * s] = thigh * shank;
        return w;
      }
      if (lo[1] > 1.28) { w[2] = sm(1.3, 1.39, p[1]); w[1] = 1 - w[2]; return w; }   // the head, hair and neck
      // the jacket, shirt and hands: the waist, and the arms: near the line of the upper arm, or past it
      const s = p[2] < 0 ? 0 : 1, A = 3 + 2 * s, sh = S.from[A], el = S.to[A], u = to(sh, el).normalize(), t = along(sh, u), off = v.clone().sub(V(sh)).addScaledVector(u, -t).length();
      const arm = Math.max(sm(0.2, 0.25, p[0]), sm(-0.05, 0.075, t) * (1 - sm(0.085, 0.13, off))), fore = sm(-0.045, 0.045, along(el, u.clone().add(to(el, S.to[A + 1]).normalize()).normalize()));
      const chest = sm(-0.07, 0.08, along(S.from[1], to(S.from[1], S.to[1]).normalize()));
      w[0] = (1 - arm) * (1 - chest); w[1] = (1 - arm) * chest; w[A] = arm * (1 - fore); w[A + 1] = arm * fore;
      return w;
    });
    // the turn of each leg segment and foot, about its joint, from the model's place to the seat's
    const turn = [];
    for (const s of [0, 1]) {
      const i = 7 + 2 * s, h0 = was.hip[s], k0 = was.knee[s], a0 = was.ankle[s], h1 = S.from[i], k1 = S.to[i], a1 = S.to[i + 1];
      const mid = (a, b) => V(a).add(V(b)).multiplyScalar(0.5), f0 = V(k0).sub(mid(h0, a0)), f1 = V(k1).sub(mid(h1, a1));   // the knees' fronts
      const by = (o, b0, d, b1) => ({ o: V(o), q: new T.Quaternion().setFromRotationMatrix(b1.multiply(b0.transpose())), to: V(d) });
      turn[i] = by(h0, basis(f0, to(k0, h0)), h1, basis(f1, to(k1, h1)));
      turn[i + 1] = by(k0, basis(f0, to(a0, k0)), k1, basis(f1, to(a1, k1)));
      // the foot: its toe forward, a little down and out, its sole level across
      const side0 = new T.Vector3().crossVectors(f0, to(k0, h0));
      turn[FOOT + s] = by(a0, basis(side0, to(a0, was.toe[s])), a1, basis(new T.Vector3(0, 0, 1), new T.Vector3(0.9, -0.45, s ? 0.12 : -0.12)));
    }
    const t = new T.Vector3(), placed = P.map((p, i) => {
      const w = weights[i], v = V(p), out = new T.Vector3(), q = new T.Quaternion(0, 0, 0, 0);
      for (let k = 0; k < w.length; k++) {
        if (!w[k]) continue;
        const m = turn[k];
        if (!m) { out.addScaledVector(v, w[k]); q.w += w[k]; continue; }
        out.addScaledVector(t.copy(v).sub(m.o).applyQuaternion(m.q).add(m.to), w[k]);
        const g = m.q.w < 0 ? -w[k] : w[k]; q.x += g * m.q.x; q.y += g * m.q.y; q.z += g * m.q.z; q.w += g * m.q.w;
      }
      return { p: out.sub(V(pivot)), q: q.normalize() };
    });
    // the skeleton: a bone at each joint, unturned as seated
    const joint = F.joints.map(j => j ? j.at : pivot), bones = F.seg.map(([name]) => { const b = new T.Bone(); b.name = name; return b; });
    F.seg.forEach(([, a], i) => { (a < 0 ? node : bones[a]).add(bones[i]); if (a >= 0) bones[i].position.copy(to(joint[a], joint[i])); });
    const skeleton = new T.Skeleton(bones, joint.map(j => new T.Matrix4().makeTranslation(pivot[0] - j[0], pivot[1] - j[1], pivot[2] - j[2])));
    const skins = meshes.map((m, k) => {
      const g = m.geometry, p = g.attributes.position, nr = g.attributes.normal, si = new Uint8Array(4 * p.count), sw = new Float32Array(4 * p.count);
      const pos = new Float32Array(3 * p.count), nor = new Float32Array(3 * p.count);   // (the loader's may be packed)
      for (let i = 0; i < p.count; i++) {
        const id = at[k][i], q = placed[id], w = weights[id].slice(0, n);
        w[8] += weights[id][FOOT]; w[10] += weights[id][FOOT + 1];
        q.p.toArray(pos, 3 * i); t.fromBufferAttribute(nr, i).applyQuaternion(q.q).toArray(nor, 3 * i);
        let j = 0; for (let b = 0; b < n; b++) if (w[b] > 0) { si[4 * i + j] = b; sw[4 * i + j] = w[b]; j++; }   // (never more than four)
      }
      const G = new T.BufferGeometry();
      G.setIndex(g.index);
      G.setAttribute('position', new T.BufferAttribute(pos, 3)); G.setAttribute('normal', new T.BufferAttribute(nor, 3));
      G.setAttribute('skinIndex', new T.BufferAttribute(si, 4)); G.setAttribute('skinWeight', new T.BufferAttribute(sw, 4));
      const o = new T.SkinnedMesh(G, m.material);
      o.name = m.name;
      m.parent.add(o); m.removeFromParent(); g.dispose();
      o.bind(skeleton, new T.Matrix4());
      return o;
    });
    return (a, b, s) => {
      for (let i = 1; i < n; i++) {
        if (a) { const k = 4 * (i - 1); bones[i].quaternion.fromArray(a, k).slerp(Qb.fromArray(b || a, k), s); } else bones[i].quaternion.identity();
      }
      for (const o of skins) o.boundingBox = null;   // (measured again when the pile-up takes it over)
    };
  }

  async function create(key, spec, renderer) {
    const gltf = await CarModels.parseGLB(key);
    const group = new T.Group();
    group.matrixAutoUpdate = false;
    group.add(gltf.scene);
    const man = spec.parts.find(p => p.name.startsWith('RIDER_')), limbs = spec.figure && man ? seat(gltf.scene.getObjectByName(man.name), spec.figure, man.pivot) : null;
    const env = CarModels.environment(renderer), paints = [], nodes = {};
    const names = new Set(spec.parts.map(p => p.name));
    gltf.scene.traverse((o) => {
      if (names.has(o.name) && !nodes[o.name]) nodes[o.name] = o;
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
      o.layers.set(1);   // solid in the glow pass, like the cars
      const m = o.material;
      m.envMap = env; m.envMapIntensity = /^paint/.test(m.name) ? 0.9 : 0.6;
      if (m.name === 'paint' && !paints.includes(m)) paints.push(m);
    });
    // each part's resting place, to put it back after a crash
    const rest = {};
    for (const [n, o] of Object.entries(nodes)) rest[n] = { parent: o.parent, p: o.position.clone(), q: o.quaternion.clone() };
    const part = (n) => spec.parts.find(p => p.name === n);
    const wheels = Object.keys(nodes).filter(n => n.startsWith('WHEEL_')), rotors = Object.keys(nodes).filter(n => n.startsWith('ROTOR_'));
    const steerN = Object.keys(nodes).find(n => n.startsWith('STEER_'));
    const steerAxis = steerN ? new T.Vector3(...part(steerN).axis).normalize() : null;
    const rear = spec.hubs.RL;   // a wheelie turns about the rear tyre's contact
    let rotorA = 0, broken = [];
    const spin = {};
    for (const n of wheels) spin[n] = 0;
    // which of the driving model's four wheels a part turns with
    const wheelOf = (n) => spec.rig === 'tracked' ? (n[6] === 'L' ? 2 : 3) : n === 'WHEEL_F' ? 0 : 2;

    const api = {
      key, group, rig: true, nodes,
      setPaint(hex) { for (const m of paints) m.color.setHex(hex); },
      setRigid(matrix, steer, spinDelta, UP, ZAXIS, st) {
        if (broken.length) api.clearDestruction();
        group.matrix.copy(matrix);
        if (st && st.wheelie) group.matrix.multiply(M.makeTranslation(rear[0], 0, 0)).multiply(Mw.makeRotationZ(st.wheelie)).multiply(M.makeTranslation(-rear[0], 0, 0));
        group.matrixWorldNeedsUpdate = true;
        for (const n of wheels) {
          // the driving model's wheel turns (the tank's: its left or right track), else the frame's turn
          spin[n] = st && st.car ? st.car.wheels[wheelOf(n)].spin : spin[n] + (spinDelta || 0);
          nodes[n].quaternion.copy(rest[n].q).multiply(Qa.setFromAxisAngle(ZAXIS, -spin[n]));
        }
        if (steerN) nodes[steerN].quaternion.copy(rest[steerN].q).multiply(Qa.setFromAxisAngle(steerAxis, -(steer || 0)));
        rotorA += 0.9;
        for (const n of rotors) nodes[n].quaternion.copy(rest[n].q).multiply(Qa.setFromAxisAngle(UP, rotorA + n.charCodeAt(6)));
      },
      // a rigid crash frame: the hull's pose, and each piece that has come off at its own
      play(view, k, k2, s) {
        const A = view.frames.poses[k], B = view.frames.poses[k2] || A;
        const pose = (a, b, out) => {
          if (!b) b = a;
          Pv.set(a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s);
          Qa.set(a[3], a[4], a[5], a[6]); Qb.set(b[3], b[4], b[5], b[6]); Qa.slerp(Qb, s);
          return out.compose(Pv, Qa, Sv);
        };
        pose(A[0], B[0], group.matrix); group.matrixWorldNeedsUpdate = true;
        view.pieces.forEach((n, i) => {
          const o = nodes[n], a = A[i + 1];
          if (!o) return;
          if (!a) { if (broken.includes(n)) api.clearDestruction(); return; }
          if (!broken.includes(n)) {   // off: out of the model, into the crash group
            group.parent.add(o); o.matrixAutoUpdate = false; broken.push(n);
          }
          pose(a, B[i + 1], o.matrix); o.matrixWorldNeedsUpdate = true;
        });
        if (limbs && A[1 + view.pieces.indexOf(man.name)]) limbs(view.frames.limbs[k], view.frames.limbs[k2], s);
        rotorA += 0.15;
        for (const n of rotors) nodes[n].quaternion.copy(rest[n].q).multiply(Qa.setFromAxisAngle(Ax.set(0, 1, 0), rotorA));
      },
      clearDestruction() {
        for (const n of broken) {
          const o = nodes[n], r = rest[n];
          r.parent.add(o); o.matrixAutoUpdate = true; o.position.copy(r.p); o.quaternion.copy(r.q);
        }
        if (limbs && broken.length) limbs();   // the rider back on the seat
        broken = [];
      },
      prepareDestruction() {}, syncDestruction() {}, updateDestruction() {},
      pieces() { return { debris: broken.map(n => nodes[n]), wheels: [] }; },
      warm(renderer, camera) { renderer.compile(group, camera); },
    };
    return api;
  }
  return { create };
})();
