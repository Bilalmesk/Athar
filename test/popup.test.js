/*
 * Athar - the popup's episode progression, in a real browser.
 *
 * Seeds positions the way the content script would have saved them, then reads
 * the cards the popup actually draws. Also writes the two screenshots.
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createHttpsServer } = require('./server');

const CERT_DIR = path.join(__dirname, '.cert');
const EXT = '/tmp/athar-ext-popup';
const PROFILE = '/tmp/athar-profile-popup';
const SHOTS = '/downloads';
const results = [];

// The fixture is a real https origin pretending to be netflix.com, so it needs
// a certificate. It is made here when it is missing and never committed: the
// directory is in .gitignore, and a private key in a public repository is not
// something a later commit can take back.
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

function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '   [' + detail + ']' : ''));
}

function extId(p) {
  const h = crypto.createHash('sha256').update(p).digest('hex').slice(0, 32);
  return [...h].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

const now = Date.now();
function entry(o) {
  return Object.assign({
    key: o.service + ':' + o.videoId, service: 'netflix', finished: false,
    epLabel: 'S' + o.season + ':E' + o.episode + ' ' + (o.name || ''),
    isEpisode: true, normShow: 'seal team', createdAt: now - 86400000, updatedAt: now - 60000
  }, o);
}

const WITH_NEXT = {
  version: 1,
  entries: {
    'netflix:100': entry({ service: 'netflix', videoId: '100', time: 2500, duration: 2520, finished: true,
      showTitle: 'Seal Team', season: 2, episode: 4, name: 'The One That Got Away', updatedAt: now - 1000 }),
    'netflix:101': entry({ service: 'netflix', videoId: '101', time: 320, duration: 2520,
      showTitle: 'Seal Team', season: 2, episode: 5, name: 'The Next One', updatedAt: now - 900000 })
  }
};

const SEASON_END = {
  version: 1,
  entries: {
    'netflix:110': entry({ service: 'netflix', videoId: '110', time: 2510, duration: 2520, finished: true,
      showTitle: 'Seal Team', season: 2, episode: 10, name: 'The Last Of The Season', updatedAt: now - 1000 }),
    'netflix:200': entry({ service: 'netflix', videoId: '200', time: 90, duration: 2500,
      showTitle: 'Seal Team', season: 3, episode: 1, name: 'A New Start', updatedAt: now - 900000 })
  }
};

const STATUS = { ts: now, url: 'https://www.netflix.com/watch/100', service: 'netflix',
  watchId: '100', adapterOk: true, videoId: '100', restorePhase: 'done', mode: 'watching' };

async function cards(page) {
  return page.evaluate(() => [...document.querySelectorAll('#list .card')].map(c => ({
    text: c.textContent.replace(/\s+/g, ' ').trim(),
    links: [...c.querySelectorAll('a')].map(a => a.getAttribute('href'))
  })));
}

(async () => {
  fs.rmSync(EXT, { recursive: true, force: true });
  fs.cpSync('.', EXT, { recursive: true,
    filter: (s) => !s.includes('node_modules') && !s.includes('.cert') && !s.includes('shots.js') });
  fs.rmSync(PROFILE, { recursive: true, force: true });

  ensureCert();
  const server = createHttpsServer('./test/.cert');
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: false,
    args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT,
      '--host-resolver-rules=MAP www.netflix.com 127.0.0.1:' + port,
      '--ignore-certificate-errors', '--no-first-run', '--no-sandbox', '--disable-gpu'],
    viewport: { width: 390, height: 820 }, deviceScaleFactor: 2
  });

  // A real Netflix page in the window, so the popup's status line reads the tab
  // it would read in use rather than its own extension URL.
  const nf = await ctx.newPage();
  await nf.goto('https://www.netflix.com/watch/100?account=bilal');
  await nf.waitForFunction(() => window.__nfReady === true, null, { timeout: 15000 });

  const page = await ctx.newPage();
  await page.goto('chrome-extension://' + extId(EXT) + '/src/popup.html');

  async function seed(data) {
    await page.evaluate((d) => new Promise(r => chrome.storage.local.set(d, r)),
      { 'athar.positions.v1': data, 'athar.status.v1': STATUS });
    await nf.bringToFront();
    await page.evaluate(() => location.reload());
    await page.waitForTimeout(700);
  }

  /* ---- a finished episode with the next one offered ------------------- */
  await seed(WITH_NEXT);
  let list = await cards(page);
  check('a finished episode stays in the list', list.length === 2, list.length + ' cards');
  const doneCard = list.find(c => /S2 E4/.test(c.text));
  check('the finished episode is marked and dimmed',
    !!doneCard && /Next: S2 E5/.test(doneCard.text),
    doneCard ? doneCard.text.slice(0, 120) : 'no card');
  check('the next episode is named, not just numbered',
    !!doneCard && /The Next One/.test(doneCard.text));
  check('and the card says where he already is in it',
    !!doneCard && /5:20 in/.test(doneCard.text),
    doneCard ? doneCard.text.slice(0, 140) : '');
  check('and it opens the next episode, not the finished one',
    !!doneCard && doneCard.links.some(h => /\/watch\/101/.test(h)),
    doneCard ? doneCard.links.join(', ') : '');
  await page.screenshot({ path: path.join(SHOTS, 'athar-next-episode.png') });

  /* ---- the last episode of a season ---------------------------------- */
  await seed(SEASON_END);
  list = await cards(page);
  const lastCard = list.find(c => /S2 E10/.test(c.text));
  check('the last episode of a season says so plainly',
    !!lastCard && /Season 2 finished/.test(lastCard.text),
    lastCard ? lastCard.text.slice(0, 120) : 'no card');
  check('and it does not point at an episode that does not exist',
    !!lastCard && lastCard.links.length === 0,
    lastCard ? lastCard.links.join(', ') || 'no links' : '');
  await page.screenshot({ path: path.join(SHOTS, 'athar-season-end.png') });

  /* ---- a finished film has no next ---------------------------------- */
  await seed({ version: 1, entries: {
    'netflix:900': entry({ service: 'netflix', videoId: '900', time: 6780, duration: 6840, finished: true,
      showTitle: 'Dune: Part Two', season: null, episode: null, isEpisode: false, normShow: 'dune part two', epLabel: '' })
  } });
  list = await cards(page);
  const finishedMentions = list[0] ? list[0].text.toLowerCase().split('finished').length - 1 : 0;
  check('a finished film says finished once and offers no next episode',
    list.length === 1 && finishedMentions === 1 && list[0].links.length === 0,
    list[0] ? list[0].text.slice(0, 100) : 'no card');

  await page.screenshot({ path: path.join(SHOTS, 'athar-finished-film.png') });
  /* ---- the platform list -------------------------------------------- */
  await seed(WITH_NEXT);
  await page.evaluate(() => { document.getElementById('platforms').open = true; });
  await page.waitForTimeout(300);
  const plats = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#platList .plat')];
    return {
      count: rows.length,
      summary: document.getElementById('platSummary').textContent,
      verified: rows.filter(r => /verified$/.test(r.textContent.trim()) && !/not supported/.test(r.textContent)).map(r => r.firstChild.textContent),
      experimental: rows.filter(r => /experimental$/.test(r.textContent.trim())).length,
      unsupported: rows.filter(r => /not supported$/.test(r.textContent.trim())).map(r => r.firstChild.textContent)
    };
  });
  check('the popup lists every service it claims', plats.count >= 15, plats.count + ' rows');
  check('and marks exactly one as verified', plats.verified.length === 1 && plats.verified[0] === 'Netflix',
    plats.summary);
  check('the unverified ones say experimental', plats.experimental >= 10, plats.experimental + ' experimental');
  check('the ones it cannot do say why', plats.unsupported.length >= 1, plats.unsupported.join(', '));
  await page.screenshot({ path: path.join(SHOTS, 'athar-platforms.png') });
  // The whole list, element-captured, so nothing is cut off by the popup height.
  const panel = await page.$('#platforms');
  await panel.screenshot({ path: path.join(SHOTS, 'athar-platforms-list.png') });

  const failed = results.filter(r => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
  await ctx.close();
  server.close();
  process.exit(failed.length ? 1 : 0);
})().catch(err => {
  console.error('TEST HARNESS ERROR:', err && err.message);
  process.exit(2);
});
