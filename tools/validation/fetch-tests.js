/* Builds tools/validation/tests.json from NHTSA's public vehicle crash test database: the 56 km/h (35 mph)
 * full-width rigid-barrier tests that tools/validate-check.js compares the simulator with. The check itself
 * works offline from tests.json; run this only to rebuild that file or add a test (24 small downloads).
 *   node tools/validation/fetch-tests.js
 *
 * Per test: the database's own record (JSON) and two accelerometer channels at the rear of the passenger
 * compartment, left and right, as recorded. Each channel must match the largest and smallest value the
 * database lists for it: the site's text (TSV) copies of three of these tests are damaged (truncated, and
 * the same file under two channel numbers), so the binary UDS files are read instead.
 * Kept: the mean of the two channels, less its mean before contact, CFC 60, every 0.2 ms from first contact.
 */
'use strict';
const fs = require('fs'), path = require('path');
const { cfc } = require('../../js/occupant.js');

const API = 'https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/metadata/';
const TESTS = {   // test number: the two channels (CURNO in the record)
  6643: [89, 90], 7873: [93, 94],        // Lexus RX 350, 2010 and 2013
  9059: [93, 94],                        // Ford Mustang, 2015
  6646: [87, 89], 7475: [93, 94],        // Ford Mustang, 2010 and 2012 (sister tests)
  3614: [89, 90],                        // Ford Crown Victoria, 2001
  5677: [89, 91], 6221: [119, 121],      // Toyota Yaris, 2007 and 2008 (sister tests)
};
const STEP = 2, END = 0.15;   // samples (0.1 ms each) between kept values, s after contact

// UDS: records of 512 bytes; the data records come last, each a 12-byte tag and 125 big-endian floats
function readUds(b, n) {
  const first = b.length / 512 - Math.ceil(n / 125), a = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const at = 512 * (first + Math.floor(k / 125));
    if (k % 125 === 0 && b.toString('latin1', at, at + 12) !== 'Y DATA      ') throw new Error('not the UDS layout expected');
    a[k] = b.readFloatBE(at + 12 + 4 * (k % 125));
  }
  return a;
}

async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

(async () => {
  const out = [];
  for (const [no, channels] of Object.entries(TESTS)) {
    const rec = JSON.parse(await get(API + no)).results[0], T = rec.TEST, V = rec.VEHICLE[0];
    const sum = [];
    let dt = 0, i0 = 0;
    for (const c of channels) {
      const I = rec.INSTRUMENTATION.find((i) => i.CURNO === c), n = I.NLP - I.NFP + 1, a = readUds(await get(I.URL_UDS), n);
      if (I.YUNITSD !== "G'S" || !/^X/.test(I.AXISD)) throw new Error(`${no}/${c}: not a longitudinal acceleration in g`);
      if (Math.abs(Math.max(...a) - I.PREMAX) > 0.01 || Math.abs(Math.min(...a) - I.PREMIN) > 0.01) throw new Error(`${no}/${c}: doesn't match the database's extremes`);
      dt = I.DELT * 1e-6; i0 = -I.NFP;
      const before = a.subarray(0, i0 - 20), bias = before.reduce((s, x) => s + x, 0) / before.length;
      cfc(a.map((x) => x - bias), dt, 60).forEach((x, i) => { sum[i] = (sum[i] || 0) - x / channels.length; });
    }
    const g = [];
    for (let i = i0; i <= i0 + Math.round(END / dt); i += STEP) g.push(+sum[i].toFixed(2));
    out.push({
      test: +no, title: T.TITLE, date: T.TSTDAT.slice(0, 10), lab: T.TSTPRFD, year: V.YEAR, vehicle: `${V.MAKED} ${V.MODELD}`,
      kmh: T.CLSSPD, massKg: V.VEHTWT, lengthBefore: V.BX1, lengthAfter: V.AX1,
      channels: channels.map((c) => { const I = rec.INSTRUMENTATION.find((i) => i.CURNO === c); return { no: c, at: I.SENLOCD, url: I.URL_UDS }; }),
      record: API + no, report: rec.REPORTS[0].URL, stepMs: STEP * dt * 1000, decelG: g,
    });
    console.log(no, T.TITLE, `${g.length} values, largest ${Math.max(...g)} g`);
  }
  fs.writeFileSync(path.join(__dirname, 'tests.json'), '[\n' + out.map((t) => JSON.stringify(t)).join(',\n') + '\n]\n');
})();
