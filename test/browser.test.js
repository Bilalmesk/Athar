/*
 * Athar - the browser test.
 *
 * Runs the extension exactly as it ships: no test-only edits to its manifest.
 * The fixture page is served over HTTPS from 127.0.0.1 and the browser is told
 * that www.netflix.com is that address, so the extension matches the real URL
 * pattern and the code under test is the code he will load.
 *
 * What this can prove: the player bridge, saving, restoring, the account
 * switch, the handover guard, per-episode keys, finished episodes, undo, start
 * over, the show-page pill, the popup.
 * What it cannot prove: that Netflix's real player exposes the same API today.
 * That needs a signed-in account; see README "What is proven".
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createHttpsServer } = require('./server');

const EXT_SRC = path.resolve(__dirname, '..');
const EXT_COPY = '/tmp/athar-ext';
const CERT_DIR = path.join(__dirname, '.cert');
const PROFILE = '/tmp/athar-profile-test';
const SHOTS = '/downloads';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  const line = (ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '   [' + detail + ']' : '');
  console.log(line);
  return ok;
}

function ensureCert() {
  fs.mkdirSync(CERT_DIR, { recursive: true });
  const key = path.join(CERT_DIR, 'key.pem');
  const cert = path.join(CERT_DIR, 'cert.pem');
  if (fs.existsSync(key) && fs.existsSync(cert)) return;
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-days', '2',
    '-subj', '/CN=www.netflix.com',
    '-addext', 'subjectAltName=DNS:www.netflix.com'
  ], { stdio: 'ignore' });
}

function extId(p) {
  const h = crypto.createHash('sha256').update(p).digest('hex').slice(0, 32);
  return [...h].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

async function getStorage(popup) {
  return popup.evaluate(() => new Promise(res => chrome.storage.local.get(null, res)));
}

function entryOf(st, id, service) {
  const doc = st['athar.positions.v1'];
  if (!doc || !doc.entries) return null;
  const svc = service || 'netflix';
  return doc.entries[svc + ':' + id] || null;
}

async function toastText(page) {
  return page.evaluate(() => {
    const h = document.getElementById('athar-ui-host');
    return h && h.shadowRoot ? h.shadowRoot.textContent : '';
  });
}

async function clickInToast(page, label) {
  return page.evaluate((text) => {
    const h = document.getElementById('athar-ui-host');
    if (!h || !h.shadowRoot) return false;
    const b = [...h.shadowRoot.querySelectorAll('button')].find(x => x.textContent.trim() === text);
    if (!b) return false;
    b.click();
    return true;
  }, label);
}

(async () => {
  ensureCert();
  fs.rmSync(EXT_COPY, { recursive: true, force: true });
  fs.cpSync(EXT_SRC, EXT_COPY, {
    recursive: true,
    filter: (src) => !src.includes('/test') && !src.includes('node_modules')
  });
  fs.rmSync(PROFILE, { recursive: true, force: true });

  const server = createHttpsServer(CERT_DIR);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const BASE = 'https://www.netflix.com';
  console.log('fixture server on 127.0.0.1:' + port);

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    args: [
      '--disable-extensions-except=' + EXT_COPY,
      '--load-extension=' + EXT_COPY,
      '--host-resolver-rules=MAP www.netflix.com 127.0.0.1:' + port + ', MAP www.primevideo.com 127.0.0.1:' + port,
      '--ignore-certificate-errors',
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      '--disable-gpu',
      '--autoplay-policy=no-user-gesture-required'
    ],
    viewport: { width: 1000, height: 700 }
  });

  const id = extId(EXT_COPY);
  const manifestVersion = JSON.parse(fs.readFileSync(path.join(EXT_COPY, 'manifest.json'), 'utf8')).version;
  const page = await ctx.newPage();
  const external = [];
  page.on('request', r => {
    const u = r.url();
    if (!u.startsWith(BASE) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
  });

  const popup = await ctx.newPage();
  await popup.goto('chrome-extension://' + id + '/src/popup.html');
  check('extension loads and its popup opens', true, 'id ' + id);

  /* ---- 1. player found, position saved ------------------------------- */
  await page.goto(BASE + '/watch/81000002?account=bilal&ep=4');
  await page.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });
  await page.evaluate(() => { document.getElementById('v').currentTime = 40; });
  await page.waitForTimeout(2600);

  let st = await getStorage(popup);
  let e = entryOf(st, '81000002');
  check('finds the player and saves a position', !!e && Math.abs(e.time - 40) <= 4,
    e ? 'saved ' + e.time : 'nothing saved');
  check('records which show and episode it was', !!e && e.showTitle === 'Test Show' && /E4/.test(e.epLabel || ''),
    e ? e.showTitle + ' / ' + e.epLabel : '');
  check('records season and episode numbers', !!e && e.season === 3 && e.episode === 4,
    e ? 'S' + e.season + ':E' + e.episode : '');
  check('records the next episode the page offered',
    !!e && e.nextVideoId === '81000005' && /Next One/.test(e.nextLabel || ''),
    e ? (e.nextVideoId + ' / ' + e.nextLabel) : 'none');
  check('says the player was found', st['athar.status.v1'] && st['athar.status.v1'].mode === 'watching',
    st['athar.status.v1'] && st['athar.status.v1'].mode);

  /* ---- 2. the account switch ---------------------------------------- */
  await page.goto(BASE + '/watch/81000002?account=friend&ep=4');
  await page.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });
  // What makes this a real account-switch test: the second account has no
  // progress of its own for this episode, which is exactly his situation.
  const startedAt = await page.evaluate(() => window.__nfInitialTime);
  check('the other account has no progress of its own here', startedAt < 1,
    'that account started this episode at ' + Number(startedAt).toFixed(1));

  let restored = true;
  try {
    await page.waitForFunction(
      () => Math.abs(document.getElementById('v').currentTime - 37) < 6, null, { timeout: 15000 });
  } catch (err) { restored = false; }
  const landedAt = await page.evaluate(() => document.getElementById('v').currentTime);
  check('restores the position on the other account', restored, 'landed at ' + landedAt.toFixed(1));

  let sawToast = true;
  try {
    await page.waitForFunction(() => {
      const h = document.getElementById('athar-ui-host');
      return !!h && !!h.shadowRoot && /Resumed at/.test(h.shadowRoot.textContent);
    }, null, { timeout: 15000 });
  } catch (err) { sawToast = false; }
  const toast = await toastText(page);
  check('tells him what it did', sawToast, toast.replace(/\s+/g, ' ').replace(/^:host[^}]*}/, '').slice(0, 90));
  await page.screenshot({ path: path.join(SHOTS, 'athar-restored.png') });

  /* ---- 3. undo ------------------------------------------------------- */
  await page.waitForFunction(() => {
    const h = document.getElementById('athar-ui-host');
    return !!h && !!h.shadowRoot && /Undo/.test(h.shadowRoot.textContent);
  }, null, { timeout: 15000 }).catch(() => {});
  const clickedUndo = await clickInToast(page, 'Undo');
  let undone = false;
  try {
    await page.waitForFunction(() => document.getElementById('v').currentTime < 3, null, { timeout: 6000 });
    undone = true;
  } catch (err) { undone = false; }
  check('undo puts him back where he was', clickedUndo && undone);

  /* ---- 4. start over ------------------------------------------------- */
  // A fresh account again: the previous one has now been given a position by
  // the restore itself, which is the whole point of the extension.
  await page.goto(BASE + '/watch/81000002?account=friend2&ep=4');
  await page.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });
  try {
    await page.waitForFunction(
      () => Math.abs(document.getElementById('v').currentTime - 37) < 6, null, { timeout: 15000 });
  } catch (err) {}
  await page.waitForFunction(() => {
    const h = document.getElementById('athar-ui-host');
    return !!h && !!h.shadowRoot && /Start over/.test(h.shadowRoot.textContent);
  }, null, { timeout: 15000 }).catch(() => {});
  const clickedStartOver = await clickInToast(page, 'Start over');
  await page.waitForTimeout(1200);
  st = await getStorage(popup);
  check('start over goes to the beginning and clears the position',
    clickedStartOver && !entryOf(st, '81000002'),
    clickedStartOver ? 'entry cleared' : 'button not found');

  /* ---- 5. two episodes of one show keep their own places ------------- */
  await page.goto(BASE + '/watch/81000002?account=bilal&ep=4');
  await page.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });
  await page.evaluate(() => { document.getElementById('v').currentTime = 50; });
  await page.waitForTimeout(6000);   // longer than the 5s save interval
  await page.goto(BASE + '/watch/81000001?account=bilal&ep=3');
  await page.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });
  await page.evaluate(() => { document.getElementById('v').currentTime = 20; });
  await page.waitForTimeout(6000);

  st = await getStorage(popup);
  const e2 = entryOf(st, '81000002');
  const e1 = entryOf(st, '81000001');
  check('two episodes of the same show keep separate places',
    !!e1 && !!e2 && Math.abs(e1.time - 20) <= 4 && Math.abs(e2.time - 50) <= 4,
    'ep3 at ' + (e1 && e1.time) + ', ep4 at ' + (e2 && e2.time));
  check('and separate episode labels',
    !!e1 && !!e2 && e1.epLabel !== e2.epLabel,
    (e1 && e1.epLabel) + ' vs ' + (e2 && e2.epLabel));

  /* ---- 6. the handover guard ---------------------------------------- */
  await page.goto(BASE + '/watch/81000002?account=bilal&ep=4');
  await page.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });
  await page.waitForTimeout(3000);
  st = await getStorage(popup);
  const before = entryOf(st, '81000002').time;
  await page.evaluate(() => {
    window.__nf.movieId = '81000003';            // player still on the old episode
    document.getElementById('v').currentTime = 120;  // while the page has moved on
  });
  await page.waitForTimeout(4500);
  st = await getStorage(popup);
  const after = entryOf(st, '81000002');
  check('saves nothing while the URL and the player disagree',
    !!after && Math.abs(after.time - before) < 6 && !entryOf(st, '81000003'),
    'ep4 stayed at ' + (after && after.time) + ', no entry for the new id');
  check('and says so in the popup status',
    st['athar.status.v1'].mode === 'handover', st['athar.status.v1'].mode);

  /* ---- 7. a finished episode is not resumed ------------------------- */
  await popup.evaluate(() => new Promise(res => {
    chrome.storage.local.get('athar.positions.v1', (cur) => {
      const doc = cur['athar.positions.v1'] || { version: 1, entries: {} };
      doc.entries['81000004'] = {
        videoId: '81000004', time: 296, duration: 300, finished: true,
        showTitle: 'Test Show', epLabel: 'E9 The Last One', season: 3, episode: 9,
        isEpisode: true, createdAt: Date.now(), updatedAt: Date.now()
      };
      chrome.storage.local.set({ 'athar.positions.v1': doc }, res);
    });
  }));
  await page.goto(BASE + '/watch/81000004?account=bilal&ep=9');
  await page.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });
  await page.waitForTimeout(5000);
  const finishedAt = await page.evaluate(() => document.getElementById('v').currentTime);
  check('a finished episode is left alone', finishedAt < 5, 'stayed at ' + finishedAt.toFixed(1));

  /* ---- 8. the show page points at the right episode ------------------ */
  await page.goto(BASE + '/title/81000099');
  await page.waitForTimeout(3000);
  const pill = await toastText(page);
  check('the show page shows the episode he was on',
    /Carry on/.test(pill) && /Test Show/.test(pill), pill.replace(/\s+/g, ' ').slice(0, 90));
  await page.screenshot({ path: path.join(SHOTS, 'athar-title-pill.png') });

  /* ---- 9. the popup ------------------------------------------------- */
  await popup.bringToFront();
  await popup.reload();
  await popup.waitForTimeout(600);
  const version = await popup.evaluate(() => document.getElementById('version').textContent);
  const listCount = await popup.evaluate(() => document.querySelectorAll('#list .card').length);
  const carryLinks = await popup.evaluate(() =>
    [...document.querySelectorAll('#list a')].map(a => a.getAttribute('href')));
  check('the popup shows its version', version === 'v' + manifestVersion, version);
  check('the popup lists the saved places', listCount >= 3, listCount + ' cards');
  check('the carry-on links point at the episode and the time',
    carryLinks.some(h => /\/watch\/81000002\?t=4[0-9]/.test(h)), carryLinks[0] || 'none');
  await popup.screenshot({ path: path.join(SHOTS, 'athar-popup.png'), fullPage: true });

  // With the Netflix tab in front, the popup should report the player.
  await page.bringToFront();
  await popup.evaluate(() => location.reload());
  await popup.waitForTimeout(1200);
  const stateText = await popup.evaluate(() => document.getElementById('state').textContent);
  check('the popup reports the player it can see', /Player found/.test(stateText), stateText);
  await popup.screenshot({ path: path.join(SHOTS, 'athar-popup-playerfound.png') });

  /* ---- 10. across services ------------------------------------------ */
  // The Netflix position for this episode is his place. Prime has its own id for
  // the same episode, and nothing but the show and the episode numbers crosses.
  await page.goto(BASE + '/watch/81000002?account=bilal&ep=4');
  await page.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });
  await page.waitForTimeout(2500);

  const prime = await ctx.newPage();
  await prime.goto('https://www.primevideo.com/detail/B0ABCDEFGH?ep=4');
  await prime.waitForFunction(() => window.__pvReady === true, null, { timeout: 15000 });

  let offered = true;
  try {
    await prime.waitForFunction(() => {
      const h = document.getElementById('athar-ui-host');
      return !!h && !!h.shadowRoot && /on Netflix/.test(h.shadowRoot.textContent);
    }, null, { timeout: 20000 });
  } catch (err) { offered = false; }
  const crossText = await prime.evaluate(() => {
    const h = document.getElementById('athar-ui-host');
    return h && h.shadowRoot ? h.shadowRoot.textContent : '';
  });
  check('a position from another service is offered, with its source named',
    offered && /Continue here from there/.test(crossText),
    crossText.replace(/\s+/g, ' ').replace(/^:host[^}]*}/, '').slice(0, 110));
  await prime.screenshot({ path: path.join(SHOTS, 'athar-cross-service.png') });

  const primeStartedAt = await prime.evaluate(() => window.__pvInitialTime);
  check('and it does not move the other service by itself', primeStartedAt < 1,
    'Prime started at ' + Number(primeStartedAt).toFixed(1));

  await prime.evaluate(() => {
    const h = document.getElementById('athar-ui-host');
    const b = [...h.shadowRoot.querySelectorAll('button')]
      .find(x => /Continue here/.test(x.textContent));
    if (b) b.click();
  });
  let crossed = true;
  try {
    await prime.waitForFunction(
      () => window.__pvTime() > 30, null, { timeout: 8000 });
  } catch (err) { crossed = false; }
  const primeNow = await prime.evaluate(() => window.__pvTime());
  check('tapping it carries him over to the same place', crossed,
    'Prime now at ' + Number(primeNow).toFixed(1));

  // The exact position on Prime must not overwrite the Netflix one, and the
  // Netflix one must not overwrite Prime's. Wait for the restore verification
  // to finish first, or setting the position mid-verification gets undone.
  await prime.waitForTimeout(4000);
  await prime.evaluate(() => { document.getElementById('pv').currentTime = 200; });
  await prime.waitForTimeout(7000);
  st = await getStorage(popup);
  const nfEntry = entryOf(st, '81000002');
  const pvEntry = entryOf(st, 'B0ABCDEFGH', 'prime');
  check('each service keeps its own position for the same episode',
    !!pvEntry && Math.abs(pvEntry.time - 200) <= 6 && Math.abs(nfEntry.time - 50) <= 6,
    'Netflix at ' + (nfEntry && nfEntry.time) + ', Prime at ' + (pvEntry && pvEntry.time));
  check('the two services are stored under different keys',
    !!pvEntry && pvEntry.key === 'prime:B0ABCDEFGH' && nfEntry.key === 'netflix:81000002',
    (pvEntry && pvEntry.key) + ' / ' + (nfEntry && nfEntry.key));

  /* ---- 11. nothing leaves the browser ------------------------------- */
  check('the extension made no request outside netflix.com', external.length === 0,
    external.slice(0, 3).join(', '));

  const failed = results.filter(r => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
  await ctx.close();
  server.close();
  process.exit(failed.length ? 1 : 0);
})().catch(err => {
  console.error('TEST HARNESS ERROR:', err && err.message);
  process.exit(2);
});
