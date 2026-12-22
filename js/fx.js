/* Event-driven effects (TRD §5.1): synthesized Web Audio sounds and a point-particle system.
 * Physics events arrive already merged within 0.1 m (physics.js); here audio is filtered by
 * fragment mass (heavy -> low crunch/thud, light -> scatter, tiny -> culled) and capped by a
 * voice limit so dense break events cannot starve the audio channel.
 *
 * Sounds are placed in 3D (HRTF panners at the event, a listener that follows the camera). In
 * slow motion they are pitched down and drawn out (setTimeScale), as a high-speed film's sound
 * would be. Besides the one-shot sounds there is a continuous structural sound whose loudness,
 * resonance and distortion follow the power the crash is dissipating (structureUpdate). */
const FX = (() => {
  'use strict';
  const T = THREE;

  // ---------------------------------------------------------------- audio
  let ctx = null, master = null, noiseBuf = null, enabled = true, engine = null;
  let rate = 1;   // pitch factor of new sounds: below 1 in slow motion
  let voiceEnds = [];   // when the sounds now playing end
  const MAX_VOICES = 14;
  // While a video is being saved (export.js) the sounds go to an offline context instead, on a
  // clock the exporter sets frame by frame: { live: the live context and output, t: the clock }.
  let cap = null;
  const now = () => cap ? cap.t : ctx.currentTime;
  // run fn ms milliseconds from now (in capture: at that point on the clock)
  function later(ms, fn) {
    if (!cap) { setTimeout(fn, ms); return; }
    const t = cap.t; cap.t += ms / 1000; fn(); cap.t = t;
  }
  // set an audio parameter now (in capture: at the clock's time)
  function setp(param, v) { if (cap) param.setValueAtTime(v, cap.t); else param.value = v; }

  function initAudio() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = enabled ? 0.7 : 0;
    master.connect(limiter(ctx));
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    decodeClips();
  }
  // a hidden tab is silent (nothing moves in it: the pages draw with requestAnimationFrame)
  let hid = false;
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) { if (ctx.state === 'running') { hid = true; ctx.suspend(); } }
    else if (hid) { hid = false; ctx.resume().catch(() => {}); }
  });
  // a limiter in front of the speakers, so the loudest moments of a crash don't clip
  function limiter(c) {
    const k = c.createDynamicsCompressor();
    k.threshold.value = -6; k.knee.value = 6; k.ratio.value = 12; k.attack.value = 0.003; k.release.value = 0.25;
    k.connect(c.destination);
    return k;
  }
  function setEnabled(on) { enabled = on; if (master) master.gain.value = on ? 0.7 : 0; }
  // playback speed of the replay (1 = real time): slow motion lowers the pitch, down to 0.4
  function setTimeScale(speed) { rate = Math.max(0.4, Math.min(1, Math.pow(speed, 0.25))); }
  const stretch = (dur) => dur / Math.sqrt(rate);
  function take(dur, force) {   // force: play even over the voice limit (an explosion)
    if (!ctx || (!enabled && !cap)) return false;
    const t = now();
    voiceEnds = voiceEnds.filter(e => e > t);
    if (voiceEnds.length >= MAX_VOICES && !force) return false;
    voiceEnds.push(t + stretch(dur) + 0.06);
    return true;
  }
  // the listener: the camera's position and orientation, set every frame
  function listen(p, fwd, up) {
    if (!ctx) return;
    const L = ctx.listener;
    if (L.positionX) {
      setp(L.positionX, p.x); setp(L.positionY, p.y); setp(L.positionZ, p.z);
      setp(L.forwardX, fwd.x); setp(L.forwardY, fwd.y); setp(L.forwardZ, fwd.z);
      setp(L.upX, up.x); setp(L.upY, up.y); setp(L.upZ, up.z);
    } else { L.setPosition(p.x, p.y, p.z); L.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z); }
  }
  function place(pn, pos) {
    if (pn.positionX) { setp(pn.positionX, pos[0]); setp(pn.positionY, pos[1]); setp(pn.positionZ, pos[2]); }
    else pn.setPosition(pos[0], pos[1], pos[2]);
  }
  // where a sound goes: a panner at pos (world coordinates), or straight to the speakers
  function out(pos) {
    if (!pos || !ctx.createPanner) return master;
    const pn = ctx.createPanner();
    pn.panningModel = 'HRTF'; pn.distanceModel = 'inverse'; pn.refDistance = 6; pn.rolloffFactor = 0.7;
    place(pn, pos);
    pn.connect(master);
    return pn;
  }
  // soft-clipping curves for distortion, by drive
  const curves = {};
  function curve(drive) {
    const k = Math.max(0.25, Math.round(drive * 4) / 4);
    if (!curves[k]) curves[k] = Float32Array.from({ length: 1024 }, (_, i) => Math.tanh(k * (i / 511.5 - 1)) / Math.tanh(k));
    return curves[k];
  }
  function shaper(drive) { const w = ctx.createWaveShaper(); w.curve = curve(drive); w.oversample = '2x'; return w; }
  function noise({ dur, gain, type, f0, f1, Q, pos, attack = 0.002, drive = 0 }) {
    const t = now(), d = stretch(dur);
    const src = ctx.createBufferSource(); src.buffer = noiseBuf;
    src.playbackRate.value = (0.8 + Math.random() * 0.4) * rate;
    const flt = ctx.createBiquadFilter(); flt.type = type; flt.Q.value = Q || 0.7;
    flt.frequency.setValueAtTime(f0 * rate, t); flt.frequency.exponentialRampToValueAtTime(Math.max(20, f1 * rate), t + d);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    (drive ? src.connect(flt).connect(shaper(drive)) : src.connect(flt)).connect(g).connect(out(pos));
    src.start(t, Math.random() * 1.5); src.stop(t + d + 0.05);
  }
  function tone({ dur, gain, f0, f1, pos, type = 'sine' }) {
    const t = now(), d = stretch(dur);
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0 * rate, t); o.frequency.exponentialRampToValueAtTime(f1 * rate, t + d);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(out(pos));
    o.start(t); o.stop(t + d + 0.05);
  }
  // Structural crunch of the car on the barrier; intensity 0..1. Harder hits are lower, more
  // resonant and more distorted.
  function crunch(intensity, pos) {
    if (!take(0.6)) return;
    const k = Math.max(0.15, Math.min(1, intensity)), low = 1.25 - 0.5 * k;
    noise({ dur: 0.55, gain: 0.9 * k, type: 'lowpass', f0: 2400 * low, f1: 180, Q: 1.2 + 3 * k, pos, drive: 1 + 5 * k });
    noise({ dur: 0.25, gain: 0.35 * k, type: 'bandpass', f0: 3200 * low, f1: 900, Q: 6, pos });
    tone({ dur: 0.35, gain: 0.8 * k, f0: 90 * low, f1: 38, pos });
  }
  function scatter(count, pos) {
    const n = Math.min(4, 1 + Math.floor(count / 2));
    for (let i = 0; i < n; i++) later(i * (20 + Math.random() * 40) / rate, () => {
      if (!take(0.08)) return;
      noise({ dur: 0.05 + Math.random() * 0.05, gain: 0.25, type: 'bandpass', f0: 3000 + Math.random() * 3000, f1: 1500, Q: 4, pos });
    });
  }
  function thud(mass, pos) {
    if (!take(0.25)) return;
    const k = Math.min(1, mass / 40);
    noise({ dur: 0.18, gain: 0.5 * k, type: 'lowpass', f0: 700, f1: 120, pos });
    tone({ dur: 0.16, gain: 0.45 * k, f0: 140, f1: 55, pos });
  }
  function pop(pos) {
    if (!take(0.4)) return;
    noise({ dur: 0.3, gain: 0.7, type: 'highpass', f0: 900, f1: 300, pos });
    tone({ dur: 0.25, gain: 0.6, f0: 70, f1: 40, pos });
  }
  // A tyre bursting under load: a sharp bang, the thump of the casing, a rubber flap and the rush
  // of escaping air.
  function blowout(pos) {
    if (!take(0.9)) return;
    noise({ dur: 0.07, gain: 1.0, type: 'highpass', f0: 320, f1: 200, pos, attack: 0.001, drive: 3 });
    tone({ dur: 0.24, gain: 0.8, f0: 85, f1: 32, pos });
    noise({ dur: 0.35, gain: 0.3, type: 'bandpass', f0: 600, f1: 140, Q: 1.5, pos });
    noise({ dur: 0.9, gain: 0.3, type: 'highpass', f0: 5200, f1: 1800, pos, attack: 0.01 });
  }
  // The emergency-braking warning chime.
  function beep(f) {
    if (!take(0.15)) return;
    tone({ dur: 0.12, gain: 0.22, f0: f || 1760, f1: f || 1760, type: 'square' });
  }
  function hit(force, pos) {
    if (!take(0.2)) return;
    const k = Math.min(1, force / 8000);
    noise({ dur: 0.12, gain: 0.5 * k + 0.1, type: 'lowpass', f0: 1200, f1: 200, pos });
  }
  // A panel or wheel tearing off: a metallic clank (inharmonic partials) over a noise burst.
  function clank(mass, pos) {
    if (!take(0.5)) return;
    const k = Math.max(0.3, Math.min(1, mass / 20));
    noise({ dur: 0.3, gain: 0.45 * k, type: 'bandpass', f0: 1800, f1: 500, Q: 2, pos });
    for (const f of [310, 523, 847]) tone({ dur: 0.35 + Math.random() * 0.2, gain: 0.12 * k, f0: f * (0.9 + Math.random() * 0.2), f1: f * 0.8, pos, type: 'triangle' });
  }
  // Sheet metal tearing along a seam: a screech whose pitch jumps about as the tear runs, over a
  // buzzing saw tone, both driven hard.
  function tear(mass, pos) {
    if (!take(0.7)) return;
    const k = Math.max(0.35, Math.min(1, mass / 20)), t = now(), d = stretch(0.45 + 0.25 * k);
    const jitter = (n, lo, hi) => Float32Array.from({ length: n }, () => (lo + Math.random() * (hi - lo)) * rate);
    const env = (gain, attack) => { const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + d); return g; };
    const src = ctx.createBufferSource(); src.buffer = noiseBuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 9;
    bp.frequency.setValueCurveAtTime(jitter(24, 700, 3200), t, d);
    src.connect(bp).connect(shaper(4)).connect(env(0.5 * k, 0.01)).connect(out(pos));
    src.start(t, Math.random() * 1.5); src.stop(t + d + 0.05);
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueCurveAtTime(jitter(16, 90, 260), t, d);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800 * rate;
    o.connect(lp).connect(env(0.16 * k, 0.02)).connect(out(pos));
    o.start(t); o.stop(t + d + 0.05);
  }
  // Tempered glass: a sharp burst, then a shower of small tinkles.
  function glass(area, pos) {
    if (!take(0.2)) return;
    noise({ dur: 0.18, gain: 0.5, type: 'highpass', f0: 4000, f1: 2500, pos });
    const nTink = Math.min(10, 3 + Math.round(area * 2));
    for (let i = 0; i < nTink; i++) later((40 + i * (25 + Math.random() * 50)) / rate, () => {
      if (!take(0.06)) return;
      tone({ dur: 0.04 + Math.random() * 0.05, gain: 0.08, f0: 3500 + Math.random() * 4500, f1: 3000, pos, type: 'sine' });
    });
  }
  // Laminated windshield cracking: a short dry crackle.
  function crack(intensity, pos) {
    if (!take(0.15)) return;
    noise({ dur: 0.12, gain: 0.35 * intensity, type: 'bandpass', f0: 2600, f1: 1200, Q: 3, pos });
  }
  // Mass filtering: heavy fragments crunch, light ones scatter, tiny ones are culled.
  function breakSound(mass, count, pos) {
    if (mass < 5) return;
    if (mass >= 30) thud(mass, pos); else scatter(count, pos);
  }

  // The Destruction mode's sounds. An explosion (size: about 0.4 a car, 0.6 a fuel pump, 1 a gas
  // tanker): a sharp crack, a long distorted roar falling in pitch, a deep thump under it, and debris
  // raining down after. It plays even when the voices are all taken.
  function explosion(size, pos) {
    if (!take(2.5, true)) return;
    const k = Math.max(0.25, Math.min(1.2, size));
    noise({ dur: 0.12, gain: 0.9 * k, type: 'highpass', f0: 600, f1: 300, pos, attack: 0.001, drive: 4 });
    noise({ dur: 1.4 + 1.4 * k, gain: 1.1 * k, type: 'lowpass', f0: 2600, f1: 50, Q: 0.9, pos, attack: 0.004, drive: 5 });
    tone({ dur: 1.0 + 0.6 * k, gain: 1.0 * k, f0: 72, f1: 22, pos });
    tone({ dur: 0.5, gain: 0.6 * k, f0: 140, f1: 45, pos, type: 'triangle' });
    for (let i = 0; i < 3 + Math.round(4 * k); i++) later((350 + i * (90 + Math.random() * 160)) / rate, () => {
      if (!take(0.1)) return;
      noise({ dur: 0.05 + Math.random() * 0.08, gain: 0.18, type: 'bandpass', f0: 1500 + Math.random() * 3500, f1: 800, Q: 3, pos });
    });
  }
  // the score ticking up: a short bright two-note chime (bigger amounts, higher)
  function cash(big) {
    if (!take(0.2)) return;
    const f = big ? 1568 : 1319;
    tone({ dur: 0.07, gain: 0.12, f0: f, f1: f, type: 'square' });
    later(55, () => tone({ dur: 0.16, gain: 0.1, f0: f * 1.5, f1: f * 1.5, type: 'square' }));
  }
  // a medal: a rising arpeggio, longer for a better medal (1 bronze, 2 silver, 3 gold)
  function medal(level) {
    if (!ctx || (!enabled && !cap)) return;
    const notes = [523, 659, 784, 1047, 1319].slice(0, 2 + level);
    notes.forEach((f, i) => later(i * 110, () => { if (take(0.4, true)) { tone({ dur: 0.35, gain: 0.16, f0: f, f1: f, type: 'square' }); tone({ dur: 0.35, gain: 0.1, f0: f * 2, f1: f * 2, type: 'triangle' }); } }));
  }
  // the city around a junction at dusk (level 0..1, set every frame): the hum of distant traffic
  let city = null;
  function ambience(level) {
    if (!ctx) return;
    if (!city) {
      if (level <= 0 || (!enabled && !cap)) return;
      const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 260; lp.Q.value = 0.5;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(lp).connect(g).connect(master); src.start(now());
      city = { src, g };
    }
    const t = now();
    city.g.gain.setTargetAtTime(0.16 * level, t, 0.3);
    if (level <= 0) { const c = city; city = null; c.src.stop(t + 1.5); }
  }

  // The sound of the structure giving way, set every frame from the power the crash is
  // dissipating (W): about 0.5 at 1 MW, 0.85 at 5 MW, 1.2 at 25 MW. More power: louder, a higher
  // and more resonant band, more distortion, and a deeper rumble under it.
  let bed = null;
  function structureUpdate(powerW, pos) {
    if (!ctx) return;
    const lv = powerW > 1e5 ? Math.min(1.3, Math.log10(powerW / 1e5) / 2) : 0;
    if (!bed) {
      if (lv <= 0 || (!enabled && !cap)) return;
      const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
      const drive = ctx.createGain(), bp = ctx.createBiquadFilter(), g = ctx.createGain();
      bp.type = 'bandpass'; g.gain.value = 0;
      const rum = ctx.createOscillator(); rum.type = 'sawtooth';
      const rlp = ctx.createBiquadFilter(); rlp.type = 'lowpass'; rlp.frequency.value = 160;
      const rg = ctx.createGain(); rg.gain.value = 0;
      const pn = out(pos);
      src.connect(drive).connect(shaper(6)).connect(bp).connect(g).connect(pn);
      rum.connect(rlp).connect(rg).connect(pn);
      src.start(now()); rum.start(now());
      bed = { src, drive, bp, g, rum, rg, pn, quiet: 0, last: now() };
    }
    const t = now();
    if (pos && bed.pn !== master) place(bed.pn, pos);
    bed.src.playbackRate.setTargetAtTime(rate, t, 0.05);
    bed.drive.gain.setTargetAtTime(0.4 + 2.5 * lv, t, 0.03);
    bed.bp.frequency.setTargetAtTime((260 + 1100 * lv) * rate, t, 0.03);
    bed.bp.Q.setTargetAtTime(1.5 + 4 * lv, t, 0.03);
    bed.g.gain.setTargetAtTime(0.32 * lv, t, 0.03);
    bed.rum.frequency.setTargetAtTime((36 + 30 * lv) * rate, t, 0.05);
    bed.rg.gain.setTargetAtTime(0.22 * lv, t, 0.04);
    // stop it once it has been silent for a second
    bed.quiet = lv > 0 ? 0 : bed.quiet + (t - bed.last);
    bed.last = t;
    if (bed.quiet > 1) { const b = bed; bed = null; b.src.stop(t); b.rum.stop(t); }
  }

  // Metal dragged along a wall or the road, set every frame (level 0 to 1): a rough grinding hiss with
  // a wavering ring in it. Quiet for half a second, it stops.
  let grind = null;
  function scrape(level, pos) {
    if (!ctx) return;
    if (!grind) {
      if (level < 0.02 || (!enabled && !cap)) return;
      const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
      const bp = ctx.createBiquadFilter(), ring = ctx.createBiquadFilter(), g = ctx.createGain(), rg = ctx.createGain(), pn = out(pos);
      bp.type = 'bandpass'; bp.Q.value = 0.8; ring.type = 'bandpass'; ring.Q.value = 14; g.gain.value = rg.gain.value = 0;
      src.connect(bp).connect(shaper(3)).connect(g).connect(pn); src.connect(ring).connect(rg).connect(pn);
      src.start(now());
      grind = { src, bp, ring, g, rg, pn, quiet: 0, last: now() };
    }
    const t = now(), k = Math.min(1, level);
    if (pos && grind.pn !== master) place(grind.pn, pos);
    grind.src.playbackRate.setTargetAtTime(rate * (0.8 + 0.3 * k), t, 0.05);
    grind.bp.frequency.setTargetAtTime((900 + 1500 * k) * rate, t, 0.04);
    grind.ring.frequency.setTargetAtTime((2100 + 700 * Math.sin(t * 9) + 900 * k) * rate, t, 0.04);
    grind.g.gain.setTargetAtTime(0.16 * k, t, 0.04); grind.rg.gain.setTargetAtTime(0.5 * k, t, 0.04);
    grind.quiet = k > 0.02 ? 0 : grind.quiet + (t - grind.last); grind.last = t;
    if (grind.quiet > 0.5) { grind.src.stop(t); grind = null; }
  }

  // Saving a video: from beginCapture until endCapture the sounds are rendered offline, for a
  // recording `seconds` long, at the times captureClock sets. endCapture returns the AudioBuffer.
  function stopLoops() {
    const t = now();
    if (bed) { bed.src.stop(t); bed.rum.stop(t); bed = null; }
    if (grind) { grind.src.stop(t); grind = null; }
    if (burn) { burn.roar.src.stop(t); burn.hiss.src.stop(t); burn = null; }
    if (city) { city.src.stop(t); city = null; }
  }
  function beginCapture(seconds) {
    initAudio();
    if (!ctx || cap || typeof OfflineAudioContext !== 'function') return false;
    stopLoops();
    const off = new OfflineAudioContext(2, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate);
    const m = off.createGain(); m.gain.value = 0.7; m.connect(limiter(off));
    cap = { live: { ctx, master }, t: 0 };
    ctx = off; master = m; voiceEnds = [];
    return true;
  }
  function captureClock(t) { if (cap) cap.t = t; }
  function endCapture(render = true) {
    if (!cap) return Promise.resolve(null);
    stopLoops();
    const off = ctx;
    ({ ctx, master } = cap.live); cap = null; voiceEnds = [];
    return render ? off.startRendering() : Promise.resolve(null);
  }

  function engineStart() {
    if (!ctx || engine) return;
    engine = sampleEngine();
    if (engine) return;
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    const o2 = ctx.createOscillator(); o2.type = 'square';
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 500;
    const g = ctx.createGain(); g.gain.value = 0.0001;
    o.connect(f); o2.connect(f); f.connect(g).connect(master);
    o.start(); o2.start();
    g.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + 0.4);
    engine = { o, o2, g, f };
  }
  // rpm: the engine's revs if the caller models a gearbox (the Race game); else a sawtooth from the speed
  function engineUpdate(kmh, load, rpmIn) {
    if (!engine) return;
    const t = ctx.currentTime, rpm = rpmIn || 900 + (kmh % 45) * 90 + kmh * 12;
    if (engine.sample) { sampleEngineUpdate(engine, kmh, load, rpm); return; }
    engine.o.frequency.setTargetAtTime(rpm / 30, t, 0.05);
    engine.o2.frequency.setTargetAtTime(rpm / 60, t, 0.05);
    engine.f.frequency.setTargetAtTime(350 + 600 * Math.max(0, load), t, 0.08);
  }
  function engineStop() {
    if (!engine) return;
    const e = engine; engine = null;
    e.g.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.03);
    setTimeout(() => { if (e.sample) { for (const L of e.layers) L.src.stop(); } else { e.o.stop(); e.o2.stop(); } }, 300);
  }

  // After the crash: the roar and crackle of a fire, the hiss of steam (levels 0..1, set every frame).
  let burn = null;
  function fireUpdate(fire, steam) {
    if (!ctx) return;
    if (!burn) {
      if (fire <= 0 && steam <= 0) return;
      const loop = (type, f, Q) => {
        const src = ctx.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
        const flt = ctx.createBiquadFilter(); flt.type = type; flt.frequency.value = f; flt.Q.value = Q;
        const g = ctx.createGain(); g.gain.value = 0;
        src.connect(flt).connect(g).connect(master); src.start(now());
        return { src, g };
      };
      burn = { roar: loop('lowpass', 420, 0.8), hiss: loop('highpass', 3200, 0.7) };
    }
    const t = now();
    burn.roar.g.gain.setTargetAtTime(0.32 * fire, t, 0.2);
    burn.hiss.g.gain.setTargetAtTime(0.07 * steam, t, 0.2);
    // crackles: a few short bursts a second while it burns
    if (fire > 0.05 && Math.random() < 0.09 * fire && take(0.08)) noise({ dur: 0.03 + Math.random() * 0.05, gain: 0.12 + 0.25 * Math.random() * fire, type: 'bandpass', f0: 1500 + Math.random() * 3000, f1: 900, Q: 2 });
    if (fire <= 0 && steam <= 0) { const b = burn; burn = null; b.roar.g.gain.setTargetAtTime(0, t, 0.05); b.hiss.g.gain.setTargetAtTime(0, t, 0.05); b.roar.src.stop(t + 0.4); b.hiss.src.stop(t + 0.4); }
  }

  // ---------------------------------------------------------------- recorded sounds
  // The games' sound effects from recordings (media/sfx/sounds.js, cut by tools/build-sfx.py from the
  // licensed recordings in media/audio): each vehicle's engine (its `sound` in js/garage.js), its engine
  // starting when it's picked in the garage, the countdown, the menus, a car flying past, the bike's and
  // the drone's crashes, lorries idling at a junction. They're decoded once the sound starts. Until
  // then, with them turned off (setRecorded(false)), or on a page without them (the simulator), the
  // synthesized sounds above play as before, and the sounds only recordings have (the menus) are silent.
  let recorded = true, voice = null, garageOn = null;
  const clips = {};
  function decodeClips() {
    const D = window.SFX_DATA;
    if (!D || decodeClips.started) return;
    decodeClips.started = true;
    for (const name in D.clips) {
      const bin = atob(D.clips[name]), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      ctx.decodeAudioData(u8.buffer).then((b) => {
        clips[name] = b;
        if (engine && !engine.sample && sampleReady()) { engineStop(); engineStart(); }   // the recording takes over
      }, () => { /* left synthesized */ });
    }
  }
  const clipOf = (name) => (recorded && name && clips[name]) || null;
  function setRecorded(on) {
    recorded = !!on;
    if (engine) { engineStop(); engineStart(); }
  }
  // a clip once, at pos (world) or straight to the speakers; slow: pitched down and drawn out in slow
  // motion, as the synthesized crash sounds are. -> { src, g } playing, or null (no clip, or no voice free)
  function clip(name, { pos = null, gain = 1, slow = false, force = false } = {}) {
    const buf = ctx && clipOf(name), r = slow ? rate : 1;
    if (!buf || !take(buf.duration / r * Math.sqrt(rate), force)) return null;
    const src = ctx.createBufferSource(), g = ctx.createGain();
    src.buffer = buf; src.playbackRate.value = r; g.gain.value = gain;
    src.connect(g).connect(out(pos));
    src.start(now());
    return { src, g };
  }
  // the countdown: a beep for 3, 2 and 1, then the start (go)
  function count(go) { if (!clip(go ? 'go' : 'count', { gain: 0.55, force: true })) beep(go ? 880 : 440); }
  // the menus: 'move' (another car, row or track), 'pick' (a paint), 'ok' (start, a button), 'back'
  function ui(kind) { clip('menu-' + kind, { gain: 0.4, force: true }); }
  // a car flying past (a near miss) at pos; false without the recording (the caller has its own sound)
  function passBy(pos) { return !!clip('passby', { pos, gain: 1.1 }); }
  // a vehicle's own crash (its sound.crash: the bike, the drone) at its first impact; false without one
  function crashClip(sound, pos) { return !!(sound && clip(sound.crash, { pos, gain: 1.4, slow: true, force: true })); }
  // the garage: the picked vehicle's engine starting or revving (its sound.start), one at a time, the
  // idling engine dropped back under it
  function garage(sound) {
    const t = ctx ? ctx.currentTime : 0;
    if (garageOn) { garageOn.g.gain.setTargetAtTime(0, t, 0.05); garageOn.src.stop(t + 0.3); garageOn = null; }
    const p = sound && clip(sound.start, { gain: 0.8, force: true });
    if (engine && engine.duck) engine.duck.gain.setTargetAtTime(p ? 0.15 : 1, t, p ? 0.05 : 0.2);
    if (!p) return;
    garageOn = p;
    p.src.onended = () => { if (garageOn === p) { garageOn = null; if (engine && engine.duck) engine.duck.gain.setTargetAtTime(1, ctx.currentTime, 0.3); } };
  }
  // The engine: engineVoice(sound, idle, redline, top) picks a vehicle's recordings (its `sound`), its
  // rev range (rpm) and top speed (km/h, for the tracks). Each loop is pitched by the revs over the revs
  // it was recorded at, the change squeezed (to the power 0.6) so a loop isn't stretched past what it
  // can carry; the idle loop crossfades to the drive loop between 1.15 and 2.2 times idle; the tracks
  // follow the speed. More throttle is louder and brighter.
  function engineVoice(sound, idle, redline, top) {
    if (voice && sound === voice.sound) return;
    voice = sound ? { sound, idle, redline, top } : null;
    if (engine) { engineStop(); engineStart(); }
  }
  const sampleReady = () => { const S = voice && voice.sound; return !!(S && [S.idle, S.drive, S.tracks].filter(Boolean).every((n) => clipOf(n))); };
  function sampleEngine() {
    if (!sampleReady()) return null;
    const S = voice.sound, D = window.SFX_DATA, t = ctx.currentTime;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.5;
    const duck = ctx.createGain(), g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.4);
    f.connect(duck).connect(g).connect(master);
    const loop = (name, kind) => {
      const [pad, len, rpm] = D.loops[name], src = ctx.createBufferSource(), lg = ctx.createGain();
      src.buffer = clips[name]; src.loop = true; src.loopStart = pad; src.loopEnd = pad + len;
      lg.gain.value = 0;
      src.connect(lg).connect(f); src.start(t, pad + Math.random() * len);
      return { kind, src, lg, rpm };
    };
    const layers = [S.idle && loop(S.idle, 'idle'), S.drive && loop(S.drive, 'drive'), S.tracks && loop(S.tracks, 'tracks')].filter(Boolean);
    const e = { sample: true, f, duck, g, layers };
    sampleEngineUpdate(e, 0, 0, voice.idle);   // idling until the game says otherwise
    return e;
  }
  const smooth = (a, b, x) => { const u = Math.max(0, Math.min(1, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
  function sampleEngineUpdate(e, kmh, load, rpm) {
    const t = ctx.currentTime, v = voice, S = v.sound, ld = Math.max(0, Math.min(1, load));
    const two = e.layers.some((L) => L.kind === 'idle') && e.layers.some((L) => L.kind === 'drive');
    const w = two ? smooth(v.idle * 1.15, v.idle * 2.2, rpm) : 1;   // 0: idling, 1: under way
    for (const L of e.layers) {
      if (L.kind === 'tracks') {
        const s = Math.min(1, Math.abs(kmh) / (v.top || 80));
        L.src.playbackRate.setTargetAtTime(0.6 + 0.7 * s, t, 0.1);
        L.lg.gain.setTargetAtTime(0.9 * Math.min(1, Math.abs(kmh) / 12), t, 0.1);
        continue;
      }
      L.src.playbackRate.setTargetAtTime(Math.max(0.5, Math.min(2.5, Math.pow(rpm * (S.pitch || 1) / L.rpm, 0.6))), t, 0.05);
      L.lg.gain.setTargetAtTime(L.kind === 'idle' ? Math.cos(w * Math.PI / 2) : Math.sin(w * Math.PI / 2), t, 0.08);
    }
    e.f.frequency.setTargetAtTime(2500 + 9000 * ld, t, 0.08);
    e.g.gain.setTargetAtTime(0.5 + 0.25 * ld, t, 0.1);
  }
  // lorries idling nearby (the Destruction mode): the nearest two's diesel engines where they are,
  // higher as they pull away. list: [{ x, y, z, kmh }], nearest first
  const idlers = [];
  function trafficIdle(list) {
    if (!ctx || cap) return;
    const buf = clipOf('idle-diesel'), t = now();
    for (let i = 0; i < 2; i++) {
      const it = buf && list[i];
      let I = idlers[i];
      if (it && !I) {
        const [pad, len] = window.SFX_DATA.loops['idle-diesel'], src = ctx.createBufferSource(), g = ctx.createGain(), pn = out([it.x, it.y, it.z]);
        src.buffer = buf; src.loop = true; src.loopStart = pad; src.loopEnd = pad + len;
        g.gain.value = 0; src.connect(g).connect(pn); src.start(t, pad + Math.random() * len);
        I = idlers[i] = { src, g, pn };
      }
      if (!I) continue;
      if (it) {
        if (I.pn !== master) place(I.pn, [it.x, it.y, it.z]);
        I.src.playbackRate.setTargetAtTime(1 + Math.min(0.6, it.kmh / 60), t, 0.2);
        I.g.gain.setTargetAtTime(0.7, t, 0.3);
      } else { I.g.gain.setTargetAtTime(0, t, 0.2); I.src.stop(t + 1); idlers[i] = null; }
    }
  }
  // the Sound effects button: recorded or synthesized (?sfx=synth or recorded; else as last chosen)
  function recordedChoice(button) {
    const q = new URLSearchParams(location.search).get('sfx');
    let on = q === 'synth' ? false : q === 'recorded' ? true : (() => { try { return localStorage.getItem('sound-effects') !== 'synth'; } catch (e) { return true; } })();
    const label = () => {
      if (!button) return;
      button.innerHTML = `Sound effects: <b>${on ? 'Recorded' : 'Synthesized'}</b>`;
      button.title = on ? 'Engines, the countdown, the menus and some crashes from recordings. Click for the synthesized sounds.' : 'Every sound synthesized as it plays. Click for the recordings.';
    };
    setRecorded(on); label();
    if (button) button.addEventListener('click', () => { button.blur(); on = !on; setRecorded(on); label(); try { localStorage.setItem('sound-effects', on ? 'recorded' : 'synth'); } catch (e) { /* not kept */ } });
    return { get on() { return on; } };
  }

  // ---------------------------------------------------------------- particles
  const VERT = `
    attribute float size; attribute float alpha; attribute vec3 pcolor;
    uniform float scale;
    varying vec3 vColor; varying float vAlpha;
    void main() {
      vColor = pcolor; vAlpha = alpha;
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = size * scale / max(0.1, -mv.z);
      gl_Position = projectionMatrix * mv;
    }`;
  const FRAG = `
    varying vec3 vColor; varying float vAlpha;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5) discard;
      gl_FragColor = vec4(vColor, vAlpha * smoothstep(0.5, 0.15, d));
    }`;
  // the glow layer (blurred into a bloom): only kinds with a glow, e.g. hot sparks
  const GLOW_VERT = VERT.replace('attribute float alpha;', 'attribute float alpha; attribute float glow;').replace('vAlpha = alpha;', 'vAlpha = alpha * glow;');
  const GLOW_FRAG = `
    varying vec3 vColor; varying float vAlpha;
    void main() {
      float d = length(gl_PointCoord - 0.5);
      if (d > 0.5 || vAlpha <= 0.0) discard;
      gl_FragColor = vec4(vColor * vAlpha * smoothstep(0.5, 0.0, d), 1.0);
    }`;
  const KINDS = {
    dust: { color: [0.62, 0.58, 0.52], size: [0.25, 0.7], grow: 0.5, life: [1.2, 2.6], speed: [0.4, 1.8], up: 0.6, gravity: -0.15, drag: 1.6, alpha: 0.45, glow: 0 },
    chip: { color: [0.58, 0.24, 0.16], size: [0.04, 0.07], grow: 0, life: [1.0, 1.8], speed: [1.5, 4.5], up: 1.2, gravity: 1, drag: 0.1, alpha: 1, glow: 0 },
    // (hot: drawn as streaks, see Particles; bounce: how much speed a bounce leaves)
    spark: { hot: true, size: [0.004, 0.010], life: [0.18, 0.75], speed: [3, 13], up: 0.8, gravity: 1, drag: 0.9, bounce: 0.45 },
    glass: { color: [0.75, 0.88, 0.95], size: [0.02, 0.04], grow: 0, life: [0.6, 1.2], speed: [1, 3], up: 0.5, gravity: 1, drag: 0.2, alpha: 0.9, glow: 0 },
    water: { color: [0.72, 0.84, 0.95], size: [0.06, 0.12], grow: 0.8, life: [0.7, 1.3], speed: [6, 9], up: 1, gravity: 1, drag: 0.35, alpha: 0.6, glow: 0 },   // a burst hydrant (the Race game)
    // an explosion's flying embers and blackened bits (the Destruction mode)
    ember: { hot: true, size: [0.025, 0.055], life: [0.8, 2.2], speed: [6, 18], up: 1.6, gravity: 0.6, drag: 0.6, bounce: 0.3 },
    debris: { color: [0.16, 0.15, 0.14], size: [0.08, 0.16], grow: 0, life: [1.4, 2.6], speed: [5, 14], up: 1.8, gravity: 1, drag: 0.15, alpha: 1, glow: 0 },
  };

  // hot sparks: each a thin streak from where it is back to where it was SHUTTER s ago, facing the
  // camera, at least a pixel and a half wide; white-hot, cooling through yellow and orange to red
  const SHUTTER = 1 / 45;
  const HOT_VERT = `
    attribute vec3 iPos; attribute vec3 iVel; attribute vec2 iHot;   // iHot: width (m), heat
    uniform float scale; uniform float wide;
    varying vec2 vQ; varying float vHeat;
    void main() {
      vQ = position.xy; vHeat = iHot.y;
      vec4 a = modelViewMatrix * vec4(iPos, 1.0), b = modelViewMatrix * vec4(iPos - iVel * SHUTTER, 1.0);
      a.z = min(a.z, -0.12); b.z = min(b.z, -0.12);
      vec2 d = a.xy / -a.z - b.xy / -b.z;
      float l = length(d); d = l > 1e-5 ? d / l : vec2(0.0, 1.0);
      vec4 p = mix(b, a, position.y + 0.5);
      float w = max(iHot.x * wide, 0.75 * wide * -p.z / scale);
      p.xy += (vec2(-d.y, d.x) * position.x * 2.0 + d * position.y * 2.0) * w;
      gl_Position = projectionMatrix * p;
    }`.replace(/SHUTTER/g, SHUTTER.toFixed(5));
  const HOT_FRAG = `
    uniform float gain;
    varying vec2 vQ; varying float vHeat;
    void main() {
      float across = 1.0 - abs(vQ.x) * 2.0, along = vQ.y + 0.5, h = vHeat;
      vec3 c = clamp(vec3(0.35 + 1.5 * h, 0.05 + 1.15 * h * h + 0.1 * h, 1.05 * h * h * h * h), 0.0, 1.0);
      gl_FragColor = vec4(c, gain * smoothstep(0.0, 0.6, across) * (0.12 + 0.88 * along * along) * min(1.0, h * 4.0));
    }`;

  /* spawn(x, y, z, count, kind, dir): count particles of one of the KINDS at a point, leaving in every
   * direction, more toward dir. jet(x, y, z, count, kind, vx, vy, vz, spread): the same, moving at the
   * given velocity, each up to `spread` m/s off it (sparks from metal dragged along).
   * opts.ground(x, z): the ground's height, for them to fall to (taken where they start; default 0).
   * detail (0 to 1): the share of what's asked for that is made, for slower graphics. */
  class Particles {
    constructor(scene, max = 3000, opts = {}) {
      this.max = max; this.n = 0; this.detail = 1; this.ground = opts.ground || null;
      this.pos = new Float32Array(3 * max); this.col = new Float32Array(3 * max);
      this.size = new Float32Array(max); this.alpha = new Float32Array(max); this.glow = new Float32Array(max);
      this.vel = new Float32Array(3 * max); this.life = new Float32Array(max); this.maxLife = new Float32Array(max);
      this.kind = new Array(max); this.size0 = new Float32Array(max); this.floor = new Float32Array(max);
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(this.pos, 3).setUsage(T.DynamicDrawUsage));
      g.setAttribute('pcolor', new T.BufferAttribute(this.col, 3).setUsage(T.DynamicDrawUsage));
      g.setAttribute('size', new T.BufferAttribute(this.size, 1).setUsage(T.DynamicDrawUsage));
      g.setAttribute('alpha', new T.BufferAttribute(this.alpha, 1).setUsage(T.DynamicDrawUsage));
      g.setAttribute('glow', new T.BufferAttribute(this.glow, 1).setUsage(T.DynamicDrawUsage));
      g.setDrawRange(0, 0);
      this.geo = g;
      this.mat = new T.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { scale: { value: 600 } }, transparent: true, depthWrite: false });
      this.points = new T.Points(g, this.mat);
      this.points.frustumCulled = false;
      this.points.layers.set(2);   // effects
      scene.add(this.points);
      // the same points on the glow layer, drawn larger so the bloom has something to spread
      this.glowMat = new T.ShaderMaterial({ vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, uniforms: { scale: { value: 600 } }, transparent: true, depthWrite: false, blending: T.AdditiveBlending });
      this.glowPoints = new T.Points(g, this.glowMat);
      this.glowPoints.frustumCulled = false;
      this.glowPoints.layers.set(3);
      scene.add(this.glowPoints);
      // the hot ones: a pool of their own, the streaks and their wider twins on the glow layer
      const H = this.hot = { n: 0, pos: new Float32Array(3 * max), vel: new Float32Array(3 * max), heat: new Float32Array(2 * max), life: new Float32Array(max), maxLife: new Float32Array(max), floor: new Float32Array(max), kind: new Array(max) };
      const hg = H.geo = new T.InstancedBufferGeometry(), quad = new T.PlaneGeometry(1, 1);
      hg.index = quad.index; hg.setAttribute('position', quad.attributes.position);
      const attr = (name, a, n) => { const A = new T.InstancedBufferAttribute(a, n).setUsage(T.DynamicDrawUsage); hg.setAttribute(name, A); return A; };
      H.attrs = [attr('iPos', H.pos, 3), attr('iVel', H.vel, 3), attr('iHot', H.heat, 2)];
      hg.instanceCount = 0;
      const hot = (wide, gain, layer) => {
        const m = new T.Mesh(hg, new T.ShaderMaterial({ vertexShader: HOT_VERT, fragmentShader: HOT_FRAG, uniforms: { scale: { value: 600 }, wide: { value: wide }, gain: { value: gain } }, transparent: true, depthWrite: false, side: T.DoubleSide, blending: T.AdditiveBlending }));
        m.frustumCulled = false; m.layers.set(layer); m.renderOrder = 6;
        scene.add(m);
        return m;
      };
      H.mesh = hot(1, 1, 2); H.glow = hot(3, 0.3, 3);
    }
    setScale(px) { this.mat.uniforms.scale.value = px; this.glowMat.uniforms.scale.value = 1.6 * px; this.hot.mesh.material.uniforms.scale.value = this.hot.glow.material.uniforms.scale.value = px; }
    // how many of `count` to make, by detail (a fraction left over is a chance of one more)
    share(count) { const c = count * this.detail, f = Math.floor(c); return f + (Math.random() < c - f ? 1 : 0); }
    spawn(x, y, z, count, kindName, dir) {
      const k = KINDS[kindName], fl = this.ground ? this.ground(x, z) : 0;
      for (let c = this.share(count); c > 0; c--) {
        const sp = k.speed[0] + Math.random() * (k.speed[1] - k.speed[0]);
        let vx = Math.random() * 2 - 1, vy = Math.random() * k.up, vz = Math.random() * 2 - 1;
        if (dir) { vx += dir[0] * 1.2; vy += dir[1] * 1.2; vz += dir[2] * 1.2; }
        const l = (Math.hypot(vx, vy, vz) || 1) / sp;
        if (!this.make(k, x + (Math.random() - 0.5) * 0.2, y + Math.random() * 0.1, z + (Math.random() - 0.5) * 0.2, vx / l, vy / l, vz / l, fl)) return;
      }
    }
    jet(x, y, z, count, kindName, vx, vy, vz, spread) {
      const k = KINDS[kindName], fl = this.ground ? this.ground(x, z) : 0;
      for (let c = this.share(count); c > 0; c--) {
        const s = 0.55 + 0.6 * Math.random();
        if (!this.make(k, x + (Math.random() - 0.5) * 0.12, y + Math.random() * 0.05, z + (Math.random() - 0.5) * 0.12,
          vx * s + (Math.random() * 2 - 1) * spread, vy * s + Math.random() * spread * 0.7, vz * s + (Math.random() * 2 - 1) * spread, fl)) return;
      }
    }
    make(k, x, y, z, vx, vy, vz, fl) {
      const life = k.life[0] + Math.random() * (k.life[1] - k.life[0]), size = k.size[0] + Math.random() * (k.size[1] - k.size[0]);
      const S = k.hot ? this.hot : this;
      if (S.n >= this.max) return false;
      const i = S.n++, i3 = 3 * i;
      S.pos[i3] = x; S.pos[i3 + 1] = y; S.pos[i3 + 2] = z; S.vel[i3] = vx; S.vel[i3 + 1] = vy; S.vel[i3 + 2] = vz;
      S.life[i] = S.maxLife[i] = life; S.floor[i] = fl; S.kind[i] = k;
      if (k.hot) { S.heat[2 * i] = size; S.heat[2 * i + 1] = 1; return true; }
      const shade = 0.85 + Math.random() * 0.3;
      this.col[i3] = k.color[0] * shade; this.col[i3 + 1] = k.color[1] * shade; this.col[i3 + 2] = k.color[2] * shade;
      this.size0[i] = this.size[i] = size; this.alpha[i] = k.alpha; this.glow[i] = k.glow;
      return true;
    }
    update(dt) {
      if (dt > 0) this.updateHot(dt);
      if (dt <= 0 || !this.n) { this.geo.setDrawRange(0, this.n); return; }
      let i = 0;
      while (i < this.n) {
        this.life[i] -= dt;
        if (this.life[i] <= 0) { this.kill(i); continue; }
        const k = this.kind[i], i3 = 3 * i, drag = Math.exp(-k.drag * dt), fl = this.floor[i] + 0.01;
        this.vel[i3] *= drag; this.vel[i3 + 2] *= drag;
        this.vel[i3 + 1] = this.vel[i3 + 1] * drag - 9.81 * k.gravity * dt;
        this.pos[i3] += this.vel[i3] * dt; this.pos[i3 + 1] += this.vel[i3 + 1] * dt; this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
        if (this.pos[i3 + 1] < fl) { this.pos[i3 + 1] = fl; this.vel[i3 + 1] *= -0.3; this.vel[i3] *= 0.6; this.vel[i3 + 2] *= 0.6; }
        const f = this.life[i] / this.maxLife[i];
        this.alpha[i] = k.alpha * Math.min(1, f * 2.5);
        this.glow[i] = k.glow * f * f;
        this.size[i] = this.size0[i] * (1 + k.grow * (1 - f) * 3);
        i++;
      }
      for (const name of ['position', 'pcolor', 'size', 'alpha', 'glow']) this.geo.attributes[name].needsUpdate = true;
      this.geo.setDrawRange(0, this.n);
    }
    // the hot ones: thin and fast, they lose speed to the air, skip off the ground and go dark
    updateHot(dt) {
      const H = this.hot, was = H.geo.instanceCount;
      for (let i = H.n - 1; i >= 0; i--) {
        H.life[i] -= dt;
        const i3 = 3 * i;
        if (H.life[i] <= 0) {
          const j = --H.n, j3 = 3 * j;
          if (i !== j) {
            for (let d = 0; d < 3; d++) { H.pos[i3 + d] = H.pos[j3 + d]; H.vel[i3 + d] = H.vel[j3 + d]; }
            H.heat[2 * i] = H.heat[2 * j]; H.heat[2 * i + 1] = H.heat[2 * j + 1]; H.life[i] = H.life[j]; H.maxLife[i] = H.maxLife[j]; H.floor[i] = H.floor[j]; H.kind[i] = H.kind[j];
          }
          continue;
        }
        const k = H.kind[i], drag = Math.exp(-k.drag * dt), fl = H.floor[i] + 0.012;
        H.vel[i3] *= drag; H.vel[i3 + 2] *= drag; H.vel[i3 + 1] = H.vel[i3 + 1] * drag - 9.81 * k.gravity * dt;
        H.pos[i3] += H.vel[i3] * dt; H.pos[i3 + 1] += H.vel[i3 + 1] * dt; H.pos[i3 + 2] += H.vel[i3 + 2] * dt;
        if (H.pos[i3 + 1] < fl && H.vel[i3 + 1] < 0) {   // a skip, a little off its line
          H.pos[i3 + 1] = fl; H.vel[i3 + 1] *= -k.bounce;
          const v = (Math.abs(H.vel[i3]) + Math.abs(H.vel[i3 + 2])) * 0.18;
          H.vel[i3] = H.vel[i3] * 0.75 + (Math.random() - 0.5) * v; H.vel[i3 + 2] = H.vel[i3 + 2] * 0.75 + (Math.random() - 0.5) * v;
        }
        const f = H.life[i] / H.maxLife[i];
        H.heat[2 * i + 1] = 0.25 * f + 0.75 * f * Math.sqrt(f);
      }
      H.geo.instanceCount = H.n; H.mesh.visible = H.glow.visible = H.n > 0;
      if (H.n || was) for (const A of H.attrs) { A.clearUpdateRanges(); A.addUpdateRange(0, Math.max(1, H.n) * A.itemSize); A.needsUpdate = true; }
    }
    kill(i) {
      const j = --this.n;
      if (i !== j) {
        for (let d = 0; d < 3; d++) { this.pos[3 * i + d] = this.pos[3 * j + d]; this.vel[3 * i + d] = this.vel[3 * j + d]; this.col[3 * i + d] = this.col[3 * j + d]; }
        this.size[i] = this.size[j]; this.size0[i] = this.size0[j]; this.alpha[i] = this.alpha[j]; this.glow[i] = this.glow[j];
        this.life[i] = this.life[j]; this.maxLife[i] = this.maxLife[j]; this.kind[i] = this.kind[j]; this.floor[i] = this.floor[j];
      }
    }
    clear() { this.n = 0; this.geo.setDrawRange(0, 0); this.hot.n = 0; this.hot.geo.instanceCount = 0; }
  }

  // ---------------------------------------------------------------- marks on the road
  /* Rubber left by sliding tyres and scratches gouged by metal (the games): ribbons lying on the ground
   * that stay, the oldest going once `max` pieces are down. An id names a ribbon (a wheel, a corner
   * of a wreck). lay(id, x, y, z, width, strength, gouge) carries it on to a new point, a piece every
   * 20 cm or so (longer when fast); a jump of over 4 m (a gouge: 1.2 m), or lift(id), starts it afresh.
   * One mesh, one draw call; only the new pieces go to the graphics card. */
  class Marks {
    constructor(scene, max = 3000, trails = 256) {
      this.max = max; this.next = 0; this.used = 0; this.t = new Float32Array(6 * trails); this.on = new Uint8Array(trails); this.trails = trails;
      this.e = new Float32Array(6 * trails);   // each trail's last edge: its two corners
      const pos = this.pos = new Float32Array(12 * max), col = this.col = new Float32Array(16 * max), uv = this.uv = new Float32Array(8 * max), nrm = new Float32Array(12 * max), idx = new Uint32Array(6 * max);
      for (let i = 0; i < 4 * max; i++) nrm[3 * i + 1] = 1;
      for (let i = 0; i < max; i++) idx.set([4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 1, 4 * i + 3, 4 * i + 2], 6 * i);
      const g = this.geo = new T.BufferGeometry(), attr = (name, a, n) => { const A = new T.BufferAttribute(a, n).setUsage(T.DynamicDrawUsage); g.setAttribute(name, A); return A; };
      this.attrs = [attr('position', pos, 3), attr('color', col, 4), attr('uv', uv, 2)];
      g.setAttribute('normal', new T.BufferAttribute(nrm, 3)); g.setIndex(new T.BufferAttribute(idx, 1)); g.setDrawRange(0, 0);
      // the tread's lines along it, soft edges, and grain so it isn't even
      const W = 64, L = 128, px = new Uint8Array(4 * W * L), line = Float32Array.from({ length: W }, (_, i) => 0.7 + 0.3 * Math.sin(i * 0.9) * Math.sin(i * 2.3 + 1));
      for (let y = 0; y < L; y++) for (let x = 0; x < W; x++) { const o = 4 * (y * W + x), edge = Math.min(1, Math.min(x, W - 1 - x) / 9); px[o] = px[o + 1] = px[o + 2] = 255; px[o + 3] = 255 * edge * line[x] * (0.62 + 0.38 * Math.random()); }
      const tex = new T.DataTexture(px, W, L, T.RGBAFormat); tex.wrapT = T.RepeatWrapping; tex.magFilter = T.LinearFilter; tex.minFilter = T.LinearMipmapLinearFilter; tex.generateMipmaps = true; tex.anisotropy = 8; tex.needsUpdate = true;
      const mesh = this.mesh = new T.Mesh(g, new T.MeshLambertMaterial({ map: tex, vertexColors: true, transparent: true, depthWrite: false, side: T.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
      mesh.frustumCulled = false; mesh.renderOrder = 1; mesh.visible = false;
      scene.add(mesh);
    }
    lift(id) { this.on[id % this.trails] = 0; }
    lay(id, x, y, z, width, strength, gouge) {
      id %= this.trails;
      const t = this.t, o = 6 * id, e = this.e, dx = x - t[o], dz = z - t[o + 2], d = Math.hypot(dx, dz);
      if (!this.on[id] || d > (gouge ? 1.2 : 4)) { this.on[id] = 1; t[o] = x; t[o + 1] = y; t[o + 2] = z; t[o + 3] = 0; t[o + 4] = -1; return; }   // (its first piece starts at nothing)
      if (d < 0.2) return;
      const nx = -dz / d * width / 2, nz = dx / d * width / 2, first = t[o + 4] < 0, a0 = t[o + 3], a1 = Math.min(1, strength);
      if (first) { e[o] = t[o] - nx; e[o + 1] = t[o + 1]; e[o + 2] = t[o + 2] - nz; e[o + 3] = t[o] + nx; e[o + 4] = t[o + 1]; e[o + 5] = t[o + 2] + nz; t[o + 4] = 0; }
      const i = this.next, P = this.pos, C = this.col, U = this.uv, p = 12 * i, c = 16 * i, u = 8 * i;
      for (let k = 0; k < 6; k++) P[p + k] = e[o + k];
      e[o] = P[p + 6] = x - nx; e[o + 1] = P[p + 7] = y; e[o + 2] = P[p + 8] = z - nz; e[o + 3] = P[p + 9] = x + nx; e[o + 4] = P[p + 10] = y; e[o + 5] = P[p + 11] = z + nz;
      const r = gouge ? 0.52 : 0.012, gr = gouge ? 0.48 : 0.012, b = gouge ? 0.44 : 0.014;
      for (let k = 0; k < 4; k++) { C[c + 4 * k] = r; C[c + 4 * k + 1] = gr; C[c + 4 * k + 2] = b; C[c + 4 * k + 3] = k < 2 ? a0 : a1; }
      const v0 = t[o + 4], v1 = v0 + d / 1.3;
      U[u] = 0; U[u + 1] = v0; U[u + 2] = 1; U[u + 3] = v0; U[u + 4] = 0; U[u + 5] = v1; U[u + 6] = 1; U[u + 7] = v1;
      t[o] = x; t[o + 1] = y; t[o + 2] = z; t[o + 3] = a1; t[o + 4] = v1 > 1000 ? v1 - 1000 : v1;
      for (const A of this.attrs) { A.addUpdateRange(4 * A.itemSize * i, 4 * A.itemSize); A.needsUpdate = true; }
      this.next = (i + 1) % this.max; this.used = Math.min(this.max, this.used + 1);
      this.geo.setDrawRange(0, 6 * this.used); this.mesh.visible = true;
    }
    clear() { this.next = this.used = 0; this.on.fill(0); this.geo.setDrawRange(0, 0); this.mesh.visible = false; for (const A of this.attrs) A.clearUpdateRanges(); }
  }

  return { initAudio, setEnabled, setTimeScale, listen, beginCapture, captureClock, endCapture, get sampleRate() { return ctx ? ctx.sampleRate : 48000; }, crunch, scatter, thud, pop, blowout, hit, beep, breakSound, clank, tear, glass, crack, structureUpdate, engineStart, engineUpdate, engineStop, fireUpdate, scrape, Particles, Marks, get enabled() { return enabled; },
    explosion, cash, medal, ambience,
    setRecorded, recordedChoice, engineVoice, count, ui, passBy, crashClip, garage, trafficIdle,
    get soundState() { return { recorded, clips: Object.keys(clips).length, engine: engine ? (engine.sample ? 'recorded' : 'synthesized') : null }; } };
})();
