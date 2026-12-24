// Athar - the decisions, tested without a browser.
const test = require('node:test');
const assert = require('node:assert');
const policy = require('../src/policy.js');
const storeMod = require('../src/store.js');
const services = require('../src/services.js');

const NOW = 1800000000000;

test('ids must agree before anything is saved', () => {
  assert.equal(policy.idsAgree('81000002', '81000002'), true);
  assert.equal(policy.idsAgree('81000002', '81000003'), false);
  assert.equal(policy.idsAgree(null, '81000002'), false);
  assert.equal(policy.idsAgree('81000002', null), false);
  assert.equal(policy.idsAgree(81000002, '81000002'), true);
});

test('a save is refused while the URL and the player disagree', () => {
  const d = policy.decideSave({
    urlVideoId: '81000002', playerMovieId: '81000003',
    currentTime: 100, now: NOW, lastSaveAt: 0
  });
  assert.deepEqual(d, { save: false, reason: 'ids-disagree' });
});

test('a save is throttled, and a forced save is not', () => {
  const base = { urlVideoId: '1', playerMovieId: '1', currentTime: 100, now: NOW };
  assert.equal(policy.decideSave(Object.assign({}, base, { lastSaveAt: NOW - 1000 })).reason, 'throttled');
  assert.equal(policy.decideSave(Object.assign({}, base, { lastSaveAt: NOW - 6000 })).save, true);
  assert.equal(policy.decideSave(Object.assign({}, base, { lastSaveAt: NOW - 10, force: true })).save, true);
  assert.equal(policy.decideSave(Object.assign({}, base, { currentTime: 2, lastSaveAt: 0 })).reason, 'too-early');
});

test('restore: the ordinary case rewinds a few seconds', () => {
  const d = policy.decideRestore(
    { time: 1200, duration: 3000, updatedAt: NOW - 1000 },
    { now: NOW, currentTime: 0, duration: 3000 });
  assert.equal(d.action, 'seek');
  assert.equal(d.targetSec, 1197);
});

test('restore: nothing to do for a finished, expired or near-end position', () => {
  const ctx = { now: NOW, currentTime: 0, duration: 3000 };
  assert.equal(policy.decideRestore(null, ctx).reason, 'no-saved-position');
  assert.equal(policy.decideRestore({ time: 1200, finished: true, updatedAt: NOW }, ctx).reason, 'finished');
  assert.equal(policy.decideRestore({ time: 1200, updatedAt: NOW - 400 * 86400000 }, ctx).reason, 'expired');
  assert.equal(policy.decideRestore({ time: 2950, updatedAt: NOW }, ctx).reason, 'saved-near-end');
  assert.equal(policy.decideRestore({ time: 5, updatedAt: NOW }, ctx).reason, 'too-early');
});

test('restore: already there means leave the player alone', () => {
  const d = policy.decideRestore(
    { time: 1200, duration: 3000, updatedAt: NOW },
    { now: NOW, currentTime: 1198, duration: 3000 });
  assert.equal(d.action, 'none');
  assert.equal(d.reason, 'already-there');
});

test('restore: a different cut of the same id is offered, not forced', () => {
  const d = policy.decideRestore(
    { time: 1200, duration: 3000, updatedAt: NOW },
    { now: NOW, currentTime: 0, duration: 2400 });
  assert.equal(d.action, 'offer');
});

test('merge keeps an old label when the new one is blank', () => {
  const prev = { videoId: '1', showTitle: 'Show', epLabel: 'E4 Thing', season: 3, episode: 4, createdAt: NOW - 5000 };
  const merged = policy.mergeEntry(prev, { videoId: '1', time: 90, duration: 3000, now: NOW });
  assert.equal(merged.showTitle, 'Show');
  assert.equal(merged.epLabel, 'E4 Thing');
  assert.equal(merged.season, 3);
  assert.equal(merged.time, 90);
  assert.equal(merged.finished, false);
});

test('merge marks a position near the end as finished', () => {
  const merged = policy.mergeEntry(null, { videoId: '1', time: 2950, duration: 3000, now: NOW });
  assert.equal(merged.finished, true);
});

test('merge clamps a position to the duration', () => {
  const merged = policy.mergeEntry(null, { videoId: '1', time: 9999, duration: 3000, now: NOW });
  assert.equal(merged.time, 3000);
});

test('prune drops old positions and caps the list at the newest', () => {
  const mk = (id, when) => policy.mergeEntry(null, { service: 'netflix', videoId: id, time: 10, duration: 300, now: when });
  const entries = {};
  [mk('old', NOW - 400 * 86400000), mk('fresh', NOW - 1000), mk('mid', NOW - 86400000)]
    .forEach(e => { entries[e.key] = e; });
  const kept = policy.prune(entries, NOW);
  assert.deepEqual(Object.keys(kept).sort(), ['netflix:fresh', 'netflix:mid']);

  const many = {};
  for (let i = 0; i < 500; i++) {
    const e = mk('v' + i, NOW - i * 1000);
    many[e.key] = e;
  }
  const pruned = policy.prune(many, NOW);
  assert.equal(Object.keys(pruned).length, policy.DEFAULTS.maxEntries);
  assert.ok(pruned['netflix:v0']);
  assert.ok(!pruned['netflix:v499']);
});

test('the newest unfinished position is the one the popup offers', () => {
  const entries = {
    a: { videoId: 'a', time: 10, updatedAt: NOW - 5000 },
    b: { videoId: 'b', time: 20, updatedAt: NOW - 1000 },
    c: { videoId: 'c', time: 30, updatedAt: NOW, finished: true }
  };
  assert.equal(policy.mostRecentUnfinished(entries).videoId, 'b');
});

test('a show page prefers the episode that is actually on it', () => {
  const entries = {
    e3: { videoId: '3', time: 20, showTitle: 'Test Show', updatedAt: NOW - 9000 },
    e4: { videoId: '4', time: 50, showTitle: 'Test Show', updatedAt: NOW - 1000 },
    other: { videoId: '9', time: 90, showTitle: 'Some Other Show', updatedAt: NOW }
  };
  const byId = policy.pickForTitlePage(entries, { watchIds: ['3'], pageTitle: 'Watch Test Show | Netflix' });
  assert.equal(byId.how, 'episode-on-page');
  assert.equal(byId.entry.videoId, '3');

  const byTitle = policy.pickForTitlePage(entries, { watchIds: [], pageTitle: 'Watch Test Show | Netflix' });
  assert.equal(byTitle.how, 'title-match');
  assert.equal(byTitle.entry.videoId, '4');

  const none = policy.pickForTitlePage(entries, { watchIds: [], pageTitle: 'Watch Nothing | Netflix' });
  assert.equal(none.entry, null);
});

test('title normalising survives the ways Netflix writes a page title', () => {
  assert.equal(policy.normalizeTitle('Watch Test Show | Netflix Official Site'), 'test show');
  assert.equal(policy.normalizeTitle('Test Show - Netflix'), 'test show');
  assert.equal(policy.normalizeTitle('Test Show'), 'test show');
});

test('times read like a player, not like a number', () => {
  assert.equal(policy.formatTime(0), '0:00');
  assert.equal(policy.formatTime(65), '1:05');
  assert.equal(policy.formatTime(3725), '1:02:05');
});

test('the popup status covers every state it can be in', () => {
  const now = NOW;
  const watch = 'https://www.netflix.com/watch/1';
  assert.equal(policy.describeStatus(null, 'https://example.com/', now).kind, 'idle');
  assert.equal(policy.describeStatus(null, watch, now).text, 'Nothing reported yet');
  assert.equal(policy.describeStatus({ ts: now, mode: 'watching', url: watch }, watch, now).text, 'Player found');
  assert.equal(policy.describeStatus({ ts: now, mode: 'handover', url: watch }, watch, now).text, 'Episode changing');
  assert.equal(policy.describeStatus({ ts: now, mode: 'player-not-found', url: watch }, watch, now).kind, 'warn');
  assert.equal(policy.describeStatus({ ts: now, mode: 'adapter-unreachable', url: watch }, watch, now).kind, 'bad');
  assert.equal(policy.describeStatus({ ts: now, mode: 'not-a-watch-page', url: watch }, watch, now).text, 'Not playing anything');
  assert.equal(policy.describeStatus({ ts: now - 120000, mode: 'watching', url: watch }, watch, now).text, 'No report for a minute');
});

test('the store keeps one position per episode and forgets on request', async () => {
  const s = storeMod.create({ backend: storeMod.memoryBackend() });
  await s.put({ key: 'netflix:1', service: 'netflix', videoId: '1', time: 30, duration: 300, now: NOW }, policy.mergeEntry);
  await s.put({ key: 'netflix:2', service: 'netflix', videoId: '2', time: 40, duration: 300, now: NOW }, policy.mergeEntry);
  let doc = await s.readAll();
  assert.deepEqual(Object.keys(doc.entries).sort(), ['netflix:1', 'netflix:2']);
  assert.equal((await s.get('netflix:1')).time, 30);

  await s.remove('netflix:1');
  assert.equal(await s.get('netflix:1'), null);
  assert.equal((await s.readAll()).entries['netflix:2'].time, 40);

  await s.clear();
  assert.deepEqual((await s.readAll()).entries, {});
});

test('two writes at once do not lose one of them', async () => {
  const s = storeMod.create({ backend: storeMod.memoryBackend() });
  await Promise.all([
    s.put({ key: 'netflix:a', service: 'netflix', videoId: 'a', time: 10, duration: 300, now: NOW }, policy.mergeEntry),
    s.put({ key: 'netflix:b', service: 'netflix', videoId: 'b', time: 20, duration: 300, now: NOW }, policy.mergeEntry),
    s.put({ key: 'netflix:c', service: 'netflix', videoId: 'c', time: 30, duration: 300, now: NOW }, policy.mergeEntry)
  ]);
  const doc = await s.readAll();
  assert.deepEqual(Object.keys(doc.entries).sort(), ['netflix:a', 'netflix:b', 'netflix:c']);
});

test('a corrupt store is treated as empty, not as a crash', async () => {
  const backend = storeMod.memoryBackend({ 'athar.positions.v1': { version: 99, entries: { x: {} } } });
  const s = storeMod.create({ backend });
  assert.deepEqual((await s.readAll()).entries, {});
});

test('status round-trips', async () => {
  const s = storeMod.create({ backend: storeMod.memoryBackend() });
  await s.setStatus({ ts: NOW, mode: 'watching' });
  assert.equal((await s.getStatus()).mode, 'watching');
});

test('show names normalise far enough to meet across catalogues', () => {
  const n = policy.normalizeShowTitle;
  assert.equal(n('SEAL Team'), 'seal team');
  assert.equal(n('Seal Team (2017)'), 'seal team');
  assert.equal(n('The Seal Team'), 'seal team');
  assert.equal(n('S\u00c9AL T\u00c9AM'), 'seal team');
  assert.equal(n('Seal Team [Arabic]'), 'seal team');
  assert.equal(n('Seal Team (Subtitled)'), 'seal team');
  assert.equal(n('Seal Team: Season 1'), 'seal team season 1');
});

test('normalising does not merge two different shows', () => {
  const n = policy.normalizeShowTitle;
  // Country qualifiers are the whole difference between two shows.
  assert.notEqual(n('The Office (US)'), n('The Office (UK)'));
  assert.equal(n('The Office (US)'), 'office us');
});

test('a cross-service match needs the season and the episode to agree', () => {
  const now = 1800000000000;
  const nf = policy.mergeEntry(null, {
    service: 'netflix', videoId: '81000002', time: 754, duration: 3000,
    showTitle: 'SEAL Team', season: 1, episode: 4, now: now - 1000
  });
  const entries = {}; entries[nf.key] = nf;
  const base = {
    entries, service: 'prime', videoId: 'B0ABCDEFGH',
    normShow: 'seal team', season: 1, episode: 4, currentTime: 5, now
  };
  assert.equal(policy.decideCrossServiceOffer(base).action, 'offer');
  assert.equal(policy.decideCrossServiceOffer(base).targetSec, 751);
  assert.equal(policy.decideCrossServiceOffer(Object.assign({}, base, { episode: 5 })).reason, 'no-match');
  assert.equal(policy.decideCrossServiceOffer(Object.assign({}, base, { season: 2 })).reason, 'no-match');
  assert.equal(policy.decideCrossServiceOffer(Object.assign({}, base, { episode: null })).reason, 'no-match');
  assert.equal(policy.decideCrossServiceOffer(Object.assign({}, base, { normShow: 'other show' })).reason, 'no-match');
  assert.equal(policy.decideCrossServiceOffer(Object.assign({}, base, { currentTime: 600 })).reason, 'not-at-the-start');
});

test('a cross-service match is never offered over his own position on this service', () => {
  const now = 1800000000000;
  const nf = policy.mergeEntry(null, { service: 'netflix', videoId: '1', time: 754, duration: 3000, showTitle: 'Seal Team', season: 1, episode: 4, now });
  const pv = policy.mergeEntry(null, { service: 'prime', videoId: 'B0', time: 60, duration: 3000, showTitle: 'Seal Team', season: 1, episode: 4, now });
  const entries = {}; entries[nf.key] = nf; entries[pv.key] = pv;
  const d = policy.decideCrossServiceOffer({
    entries, service: 'prime', videoId: 'B0', normShow: 'seal team',
    season: 1, episode: 4, currentTime: 5, now
  });
  assert.equal(d.action, 'none');
});

test('an old position with no service is rekeyed, not lost', () => {
  const old = { '81000002': { videoId: '81000002', time: 40, duration: 300, showTitle: 'Seal Team', season: 1, episode: 4, updatedAt: 1 } };
  const migrated = policy.migrateEntries(old);
  assert.deepEqual(Object.keys(migrated), ['netflix:81000002']);
  assert.equal(migrated['netflix:81000002'].service, 'netflix');
  assert.equal(migrated['netflix:81000002'].normShow, 'seal team');
  assert.equal(migrated['netflix:81000002'].time, 40);
});

test('two services holding the same episode id do not collide', () => {
  const a = policy.mergeEntry(null, { service: 'netflix', videoId: '1234', time: 10, duration: 300, now: 1 });
  const b = policy.mergeEntry(null, { service: 'prime', videoId: '1234', time: 20, duration: 300, now: 1 });
  assert.notEqual(a.key, b.key);
  const entries = {}; entries[a.key] = a; entries[b.key] = b;
  assert.equal(Object.keys(policy.prune(entries, 2)).length, 2);
});

test('Prime identity comes from the ASIN and the page title', () => {
  const loc = { hostname: 'www.primevideo.com', pathname: '/detail/B0ABCDEFGH/ref=atv_x', search: '' };
  assert.equal(services.forHost(loc).id, 'prime');
  const ident = services.prime.identify({ title: 'Watch SEAL Team Season 1 Episode 4 | Prime Video' }, loc);
  assert.equal(ident.videoId, 'B0ABCDEFGH');
  assert.equal(ident.showTitle, 'SEAL Team');
  assert.equal(ident.season, 1);
  assert.equal(ident.episode, 4);
  assert.equal(ident.isEpisode, true);
});

test('Prime identity without season and episode says so instead of guessing', () => {
  const loc = { hostname: 'www.primevideo.com', pathname: '/detail/B0ABCDEFGH', search: '' };
  const ident = services.prime.identify({ title: 'Watch SEAL Team | Prime Video' }, loc);
  assert.equal(ident.season, null);
  assert.equal(ident.episode, null);
  assert.equal(ident.isEpisode, false);
  const entries = {};
  const d = policy.decideCrossServiceOffer({
    entries, service: 'prime', videoId: 'B0ABCDEFGH', normShow: 'seal team',
    season: ident.season, episode: ident.episode, currentTime: 1, now: 1
  });
  assert.equal(d.action, 'none');
});

test('the popup knows which host it is on', () => {
  const now = 1800000000000;
  assert.equal(policy.describeStatus({ ts: now, mode: 'watching', url: 'https://www.primevideo.com/detail/B0' },
    'https://www.primevideo.com/detail/B0', now).text, 'Player found');
});

test('the next episode comes from an episode Athar has seen, not from arithmetic', () => {
  const now = 1800000000000;
  const mk = (v, s2, e, t) => policy.mergeEntry(null, {
    service: 'netflix', videoId: v, time: t, duration: 2520,
    showTitle: 'Seal Team', season: s2, episode: e, epLabel: 'S' + s2 + ':E' + e + ' Name', isEpisode: true, now
  });
  const e4 = mk('100', 2, 4, 2500);
  const e5 = mk('101', 2, 5, 300);
  const entries = {}; [e4, e5].forEach(x => { entries[x.key] = x; });

  const next = policy.nextEpisodeFor(entries, e4);
  assert.equal(next.videoId, '101');
  assert.equal(next.season, 2);
  assert.equal(next.episode, 5);
  assert.equal(next.knownFrom, 'saved');
});

test('with no evidence of the next episode it says nothing rather than inventing one', () => {
  const now = 1800000000000;
  const e10 = policy.mergeEntry(null, {
    service: 'netflix', videoId: '300', time: 2500, duration: 2520,
    showTitle: 'Seal Team', season: 2, episode: 10, isEpisode: true, now
  });
  const entries = {}; entries[e10.key] = e10;
  assert.equal(policy.nextEpisodeFor(entries, e10), null);
  // A movie has no episode order at all.
  const film = policy.mergeEntry(null, { service: 'netflix', videoId: '9', time: 100, duration: 6000, showTitle: 'Dune', now });
  assert.equal(policy.nextEpisodeFor({}, film), null);
});

test('a next id the page offered is only used when it names the right episode', () => {
  const now = 1800000000000;
  const base = {
    service: 'netflix', videoId: '100', time: 2500, duration: 2520,
    showTitle: 'Seal Team', season: 2, episode: 4, isEpisode: true, now
  };
  const withNext = policy.mergeEntry(null, Object.assign({}, base, {
    nextVideoId: '101', nextLabel: 'S2:E5 The Next One'
  }));
  const entries = {}; entries[withNext.key] = withNext;
  const next = policy.nextEpisodeFor(entries, withNext);
  assert.equal(next.videoId, '101');
  assert.equal(next.episode, 5);
  assert.equal(next.knownFrom, 'page');
});

test('a season reads as finished only when the data shows a later season', () => {
  const now = 1800000000000;
  const mk = (v, s2, e) => policy.mergeEntry(null, {
    service: 'netflix', videoId: v, time: 2500, duration: 2520,
    showTitle: 'Seal Team', season: s2, episode: e, isEpisode: true, now
  });
  const e4 = mk('100', 2, 4), e5 = mk('101', 2, 5), s3 = mk('200', 3, 1);
  const withNext = {}; [e4, e5, s3].forEach(x => { withNext[x.key] = x; });
  assert.equal(policy.seasonNote(withNext, e4), null);

  const lastOfSeason = {}; [e4, s3].forEach(x => { lastOfSeason[x.key] = x; });
  assert.equal(policy.seasonNote(lastOfSeason, e4), 'Season 2 finished');

  const noLaterSeason = {}; noLaterSeason[e4.key] = e4;
  assert.equal(policy.seasonNote(noLaterSeason, e4), null);
});
