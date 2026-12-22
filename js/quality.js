/* Picture quality, for the frame rate: how sharp the picture is, the shadow map's size, and how much of
 * the finishing pass (post.js) is drawn.
 *
 * By itself ('auto') it starts at the page's best and watches the frame time. Over 19 ms a frame on
 * average (under about 52 frames a second) for a second or two, it goes one step down. The longest
 * frame of each average is left out: one hitch, or coming back from another tab, isn't slowness. If all the
 * steps in a row, down to the lowest, hardly help, the graphics aren't what is slow (a screen or a
 * battery saver held at 30 frames a second, a busy processor), and it goes back to the best and stays
 * there.
 *
 * create({ apply(level), button }) -> { frame(dt) }: call frame(dt) for every frame drawn, dt in
 * seconds (as long as it took: a cap would hide what a step gained). apply gets one of LEVELS: scale
 * (times the page's own pixel ratio), shadow (times its shadow map's size), glow (the finishing pass:
 * the bloom and the grade; without it the scene is drawn straight to the canvas) and rich (its ambient
 * occlusion, reflections and motion blur too). The button (optional) switches Auto, High and Low, and
 * ?quality=auto|high|low sets it for one visit; the button's choice is kept in this browser.
 */
const Quality = (() => {
  'use strict';
  const LEVELS = [
    { scale: 1, shadow: 1, glow: true, rich: true },
    { scale: 1, shadow: 0.5, glow: true, rich: false },
    { scale: 0.8, shadow: 0.5, glow: false, rich: false },
    { scale: 0.65, shadow: 0.5, glow: false, rich: false },
    { scale: 0.5, shadow: 0.5, glow: false, rich: false },
  ];
  const LOW = 3, SLOW = 0.019, HELPS = 0.85, WINDOW = 80, SETTLE = 15;   // (frames measured, and skipped after a change)
  const NEXT = { auto: 'high', high: 'low', low: 'auto' }, NAME = { auto: 'Auto', high: 'High', low: 'Low' };

  function create({ apply, button }) {
    const q = new URLSearchParams(location.search).get('quality');
    let mode = NEXT[q] ? q : (() => { try { return localStorage.getItem('picture-quality'); } catch (e) { return null; } })();
    if (!NEXT[mode]) mode = 'auto';
    let level = 0, n = 0, sum = 0, longest = 0, first = 0, watching = true;
    const set = (l) => { if (l !== level) { level = l; apply(LEVELS[l]); } n = -SETTLE; sum = longest = 0; };
    function start() {
      first = 0; watching = mode === 'auto';
      set(mode === 'low' ? LOW : 0);
      if (button) { button.innerHTML = `Picture: <b>${NAME[mode]}</b>`; button.title = mode === 'auto' ? 'The picture gets simpler if the frame rate drops. Click for High.' : mode === 'high' ? 'Always the full picture. Click for Low.' : 'A softer picture without glow, for slower graphics. Click for Auto.'; }
    }
    if (button) button.addEventListener('click', () => { button.blur(); mode = NEXT[mode]; try { localStorage.setItem('picture-quality', mode); } catch (e) { /* not kept */ } start(); });
    start();
    return {
      get level() { return level; }, get mode() { return mode; },
      frame(dt) {
        if (!watching || ++n <= 0) return;
        sum += dt; longest = Math.max(longest, dt);
        if (n < WINDOW) return;
        const mean = (sum - longest) / (n - 1);
        n = 0; sum = longest = 0;
        if (mean <= SLOW) { first = 0; return; }   // fast enough: the steps so far have helped
        if (!level) first = mean;
        if (level < LEVELS.length - 1) set(level + 1);
        else if (first && mean > HELPS * first) { watching = false; set(0); }
      },
    };
  }

  return { create, LEVELS };
})();
