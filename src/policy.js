/*
 * Athar - decisions, with no browser and no player in them.
 *
 * Everything here is a pure function of numbers and plain objects, so it can be
 * tested in Node without Netflix, a browser or an extension. content.js asks
 * these questions and then carries out the answers.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else { root.Athar = root.Athar || {}; root.Athar.policy = mod; }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULTS = {
    // Jump back a little on resume so a line of dialogue is not clipped.
    rewindSec: 3,
    // A position inside this many seconds of the end counts as finished.
    finishMarginSec: 60,
    // Below this, there is nothing worth restoring; he just pressed play.
    minRestoreSec: 20,
    // If the player is already this close to the target, do not jump at all.
    toleranceSec: 15,
    // Saved and current duration further apart than this is a different cut of
    // the same id, so do not trust the position enough to move him silently.
    durationSlackSec: 120,
    // Do not save the first seconds of an episode; they are the recap.
    minSaveSec: 5,
    saveIntervalMs: 5000,
    retentionDays: 180,
    maxEntries: 400,
    // A cross-service note is only worth showing near the start of an episode.
    crossOfferWithinSec: 60
  };

  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

  function isNum(n) { return typeof n === 'number' && isFinite(n); }

  // A save is only honest when the URL's video id and the player's own movie id
  // are the same. See the rule at the top of adapter.js.
  function idsAgree(urlVideoId, playerMovieId) {
    if (!urlVideoId || !playerMovieId) return false;
    return String(urlVideoId) === String(playerMovieId);
  }

  function isFinished(timeSec, durationSec, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    if (!isNum(timeSec) || timeSec <= 0) return false;
    if (!isNum(durationSec) || durationSec <= 0) return false;
    return timeSec >= durationSec - o.finishMarginSec;
  }

  /**
   * Should the player be moved, and where to?
   * Returns { action: 'seek' | 'offer' | 'none', targetSec?, reason }.
   * 'offer' means: we have a position but we are not confident enough to move
   * him without being asked, so show a button instead.
   */
  function decideRestore(entry, ctx, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const now = ctx.now;
    const currentTime = isNum(ctx.currentTime) ? ctx.currentTime : 0;
    const duration = isNum(ctx.duration) ? ctx.duration : 0;

    if (!entry) return { action: 'none', reason: 'no-saved-position' };
    if (!isNum(entry.time) || entry.time <= 0) return { action: 'none', reason: 'empty-position' };
    if (entry.finished) return { action: 'none', reason: 'finished' };

    const ageMs = now - (isNum(entry.updatedAt) ? entry.updatedAt : 0);
    if (ageMs > o.retentionDays * 86400000) return { action: 'none', reason: 'expired' };
    if (entry.time < o.minRestoreSec) return { action: 'none', reason: 'too-early' };
    if (duration > 0 && entry.time > duration - o.finishMarginSec) {
      return { action: 'none', reason: 'saved-near-end' };
    }

    const targetSec = Math.max(0, Math.round(entry.time - o.rewindSec));

    if (Math.abs(currentTime - targetSec) <= o.toleranceSec) {
      return { action: 'none', reason: 'already-there' };
    }

    if (isNum(entry.duration) && entry.duration > 0 && duration > 0 &&
        Math.abs(entry.duration - duration) > o.durationSlackSec) {
      return { action: 'offer', targetSec, reason: 'duration-mismatch' };
    }

    return { action: 'seek', targetSec, reason: 'saved-position' };
  }

  /**
   * Should this tick be written to storage?
   * reasons are returned so the caller (and a test) can see why it said no.
   */
  function decideSave(ctx, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    if (!idsAgree(ctx.urlVideoId, ctx.playerMovieId)) return { save: false, reason: 'ids-disagree' };
    if (!isNum(ctx.currentTime)) return { save: false, reason: 'no-time' };
    if (ctx.currentTime < o.minSaveSec) return { save: false, reason: 'too-early' };
    if (!ctx.force && ctx.now - (ctx.lastSaveAt || 0) < o.saveIntervalMs) {
      return { save: false, reason: 'throttled' };
    }
    return { save: true, reason: ctx.force ? 'forced' : 'tick' };
  }

  /**
   * Merge one observation into an entry. Pure: returns a new entry.
   * Keep the label if the fresh one is blank (SPA navigation updates the URL
   * before the header re-renders).
   */
  function mergeEntry(prev, observed, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const p = prev || {};
    const v = observed || {};
    const duration = isNum(v.duration) && v.duration > 0 ? v.duration : (p.duration || 0);
    const time = clamp(isNum(v.time) ? v.time : 0, 0, duration > 0 ? duration : 1e9);
    const service = v.service || p.service || 'netflix';
    return {
      key: entryKey(service, v.videoId),
      service: service,
      videoId: String(v.videoId),
      normShow: normalizeShowTitle(v.showTitle || p.showTitle || ''),
      time: Math.round(time * 10) / 10,
      duration: Math.round(duration * 10) / 10,
      finished: isFinished(time, duration, o),
      showTitle: v.showTitle || p.showTitle || '',
      epLabel: v.epLabel || p.epLabel || '',
      season: isNum(v.season) ? v.season : (isNum(p.season) ? p.season : null),
      episode: isNum(v.episode) ? v.episode : (isNum(p.episode) ? p.episode : null),
      isEpisode: typeof v.isEpisode === 'boolean' ? v.isEpisode
        : (typeof p.isEpisode === 'boolean' ? p.isEpisode
          : (isNum(v.season) && isNum(v.episode))),
      nextVideoId: v.nextVideoId || p.nextVideoId || null,
      nextLabel: v.nextLabel || p.nextLabel || '',
      createdAt: p.createdAt || (v.now || Date.now()),
      updatedAt: v.now || Date.now()
    };
  }

  /**
   * Bring an old store up to date: positions saved before there were services
   * were keyed by the bare Netflix video id. They are still good, so they are
   * rekeyed rather than dropped.
   */
  function migrateEntries(entries) {
    const out = {};
    const src = entries || {};
    Object.keys(src).forEach(function (k) {
      const e = src[k];
      if (!e || !e.videoId) return;
      const service = e.service || 'netflix';
      const key = e.key || entryKey(service, e.videoId);
      out[key] = Object.assign({}, e, {
        key: key,
        service: service,
        normShow: e.normShow || normalizeShowTitle(e.showTitle || '')
      });
    });
    return out;
  }

  // Old positions go stale, and the store should not grow without bound.
  function prune(entries, now, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const list = Object.keys(entries || {}).map(function (k) {
      return entries[k];
    }).filter(function (e) {
      return e && now - (e.updatedAt || 0) <= o.retentionDays * 86400000;
    }).sort(function (a, b) {
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    }).slice(0, o.maxEntries);

    const out = {};
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      out[e.key || entryKey(e.service || 'netflix', e.videoId)] = e;
    }
    return out;
  }


  /* --------------------------------------------------- episode order ---- */

  // What comes after this episode. Two sources only, both offline:
  //  1. an episode of the same show and season that Athar has already saved,
  //     which means he has been there and we know its id and name;
  //  2. an id the page itself offered while he was watching ("next episode"),
  //     captured by the adapter at save time.
  // If neither exists, the answer is nothing. It never fills the gap with a
  // guessed episode number, because a link to an episode that does not exist is
  // worse than no link at all.
  function nextEpisodeFor(entries, entry) {
    if (!entry || !isNum(entry.season) || !isNum(entry.episode)) return null;
    const norm = entry.normShow || normalizeShowTitle(entry.showTitle || '');
    if (!norm) return null;

    const all = Object.keys(entries || {}).map(function (k) { return entries[k]; }).filter(Boolean);
    const sameShow = all.filter(function (e) {
      return (e.normShow || normalizeShowTitle(e.showTitle || '')) === norm;
    });

    const seen = sameShow.filter(function (e) {
      return e.season === entry.season && e.episode === entry.episode + 1;
    }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); })[0];

    if (seen) {
      return {
        videoId: seen.videoId,
        service: seen.service,
        season: seen.season,
        episode: seen.episode,
        label: seen.epLabel || '',
        time: isNum(seen.time) ? seen.time : 0,
        duration: isNum(seen.duration) ? seen.duration : 0,
        knownFrom: 'saved'
      };
    }

    if (entry.nextVideoId) {
      return {
        videoId: entry.nextVideoId,
        service: entry.service,
        season: entry.season,
        episode: entry.episode + 1,
        label: entry.nextLabel || '',
        time: 0,
        duration: 0,
        knownFrom: 'page'
      };
    }

    return null;
  }

  // True only when the stored data shows a later season of the same show, which
  // is evidence that this one is behind him. Without that evidence it says
  // nothing: "last of the season" is not something a browser can know offline.
  function seasonNote(entries, entry) {
    if (!entry || !isNum(entry.season)) return null;
    const norm = entry.normShow || normalizeShowTitle(entry.showTitle || '');
    if (!norm) return null;
    const sameShow = Object.keys(entries || {}).map(function (k) { return entries[k]; }).filter(function (e) {
      return e && (e.normShow || normalizeShowTitle(e.showTitle || '')) === norm;
    });
    // Only the last episode we know of in that season, not every finished one.
    const laterInSeason = sameShow.filter(function (e) {
      return e.season === entry.season && isNum(e.episode) && e.episode > entry.episode;
    });
    if (laterInSeason.length) return null;
    const laterSeason = sameShow.filter(function (e) {
      return isNum(e.season) && e.season > entry.season;
    });
    return laterSeason.length ? 'Season ' + entry.season + ' finished' : null;
  }

  /**
   * The popup's cards: one per episode, with every service's position for that
   * episode inside it. This is the thing no other extension shows - the same
   * show and episode held by two services - so the grouping is the product, not
   * a presentation detail.
   *
   * Grouped by the normalised show name plus season and episode, which is the
   * only identity that survives moving between services.
   */
  function groupForPopup(entries) {
    const groups = {};
    const src = entries || {};
    Object.keys(src).forEach(function (k) {
      const e = src[k];
      if (!e || !e.videoId) return;
      const norm = e.normShow || normalizeShowTitle(e.showTitle || '');
      const gk = [norm, isNum(e.season) ? e.season : '', isNum(e.episode) ? e.episode : ''].join('|');
      let g = groups[gk];
      if (!g) {
        g = groups[gk] = {
          key: gk, normShow: norm, showTitle: '', epLabel: '',
          season: isNum(e.season) ? e.season : null,
          episode: isNum(e.episode) ? e.episode : null,
          isEpisode: !!e.isEpisode, services: [], updatedAt: 0, finished: true
        };
      }
      g.services.push(e);
      if (!g.showTitle && e.showTitle) g.showTitle = e.showTitle;
      if (!g.epLabel && e.epLabel) g.epLabel = e.epLabel;
      if (e.isEpisode) g.isEpisode = true;
      if (!e.finished) g.finished = false;
      g.updatedAt = Math.max(g.updatedAt, e.updatedAt || 0);
    });

    const list = Object.keys(groups).map(function (k) { return groups[k]; });
    list.forEach(function (g) {
      g.services.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
      const best = g.services[0];
      g.lead = best;
      g.time = best.time;
      g.duration = best.duration;
      g.progress = best.duration > 0 ? clamp(best.time / best.duration, 0, 1) : 0;
      g.serviceCount = g.services.length;
    });
    list.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    return list;
  }

  // The three numbers worth showing at the top of the popup. Honest ones: how
  // many shows, how many episodes, how many finished.
  function statsFor(entries) {
    const list = Object.keys(entries || {}).map(function (k) { return entries[k]; }).filter(Boolean);
    const shows = {};
    let finished = 0;
    list.forEach(function (e) {
      const norm = e.normShow || normalizeShowTitle(e.showTitle || '');
      if (norm) shows[norm] = true;
      if (e.finished) finished += 1;
    });
    return {
      shows: Object.keys(shows).length,
      episodes: list.length,
      finished: finished
    };
  }

  // Newest unfinished position, for the "carry on" line in the popup.
  function mostRecentUnfinished(entries) {
    const list = Object.keys(entries || {}).map(function (k) { return entries[k]; })
      .filter(function (e) { return e && !e.finished && e.time > 0; })
      .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    return list[0] || null;
  }

  // For a show's own page: pick the episode to point at. Exact id matches from
  // the episode links on the page beat a title match, because a title match can
  // be fooled by two shows with similar names.
  function pickForTitlePage(entries, ctx) {
    const watchIds = ctx.watchIds || [];
    const normTitle = normalizeTitle(ctx.pageTitle || '');
    const all = Object.keys(entries || {}).map(function (k) { return entries[k]; })
      .filter(function (e) { return e && !e.finished && e.time > 0; })
      .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });

    if (watchIds.length) {
      const onPage = all.filter(function (e) { return watchIds.indexOf(e.videoId) !== -1; });
      if (onPage.length) return { entry: onPage[0], how: 'episode-on-page' };
    }
    if (normTitle) {
      const byTitle = all.filter(function (e) {
        return normalizeTitle(e.showTitle) === normTitle;
      });
      if (byTitle.length) return { entry: byTitle[0], how: 'title-match' };
    }
    return { entry: null, how: 'none' };
  }


  /* ------------------------------------------------- across services ---- */

  // The key of a saved position: the service plus that service's own episode id.
  // Inside one service this is exact, and two services can never collide.
  function entryKey(service, videoId) {
    if (!service || !videoId) return null;
    return String(service) + ':' + String(videoId);
  }

  const LANGUAGES = [
    'arabic', 'english', 'french', 'spanish', 'german', 'italian', 'turkish',
    'hindi', 'japanese', 'korean', 'portuguese', 'russian', 'dutch', 'polish',
    'tamil', 'telugu', 'urdu', 'persian', 'hebrew', 'indonesian', 'thai'
  ];

  /**
   * Normalise a show's name far enough that two catalogues agree on it.
   *
   * It does collapse: case, accents and diacritics, punctuation, a leading
   * "the", a trailing year in brackets ("Seal Team (2017)"), a trailing
   * bracketed or "subtitled/dubbed" language note, and stray whitespace.
   *
   * It deliberately does NOT collapse:
   *  - a country qualifier, because "The Office (US)" and "The Office (UK)" are
   *    two different shows and merging them would put him in the wrong one;
   *  - remakes and reboots with the same name, for the same reason;
   *  - translated titles ("Seal Team" vs "Brigade des mers");
   *  - different shows that happen to share a name.
   *
   * The last four are why a cross-service match is only ever offered, never
   * taken, and why season and episode have to agree as well.
   */
  function normalizeShowTitle(raw) {
    let t = String(raw || '');
    try { t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {}
    t = t.toLowerCase();
    t = t.replace(/\[[^\]]*\]/g, ' ');                     // [Arabic] [Subtitled]
    t = t.replace(/\(\s*(subtitled?|subtitles?|dubbed|audio description)\s*\)/gi, ' ');
    const lang = new RegExp('\\(\\s*(' + LANGUAGES.join('|') + ')\\s*\\)', 'gi');
    t = t.replace(lang, ' ');
    t = t.replace(/\(\s*(19|20)\d{2}\s*\)/g, ' ');        // (2017)
    t = t.replace(/^\s*the\s+/, '');
    t = t.replace(/[^a-z0-9]+/g, ' ');
    return t.replace(/\s+/g, ' ').trim();
  }

  /**
   * The strongest cross-service candidate for what is playing now, or null.
   *
   * Refused rather than approximated: if either side is missing a season or an
   * episode number, there is no match. Absolute numbering, split seasons and a
   * pilot counted as episode 0 will therefore fail to match instead of matching
   * the wrong thing, which is the right way round.
   */
  function findCrossService(entries, ctx, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const now = ctx.now;
    if (!ctx.service || !ctx.normShow) return null;
    if (!isNum(ctx.season) || !isNum(ctx.episode)) return null;

    const localKey = entryKey(ctx.service, ctx.videoId);
    if (localKey && entries[localKey]) return null;          // the exact one wins

    const all = Object.keys(entries || {}).map(function (k) { return entries[k]; });
    const matches = all.filter(function (e) {
      if (!e || e.service === ctx.service) return false;
      if (!e.normShow || e.normShow !== ctx.normShow) return false;
      if (!isNum(e.season) || !isNum(e.episode)) return false;
      if (e.season !== ctx.season || e.episode !== ctx.episode) return false;
      if (e.finished) return false;
      if (!isNum(e.time) || e.time < o.minRestoreSec) return false;
      if (now - (e.updatedAt || 0) > o.retentionDays * 86400000) return false;
      return true;
    }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });

    return matches[0] || null;
  }

  /**
   * Whether to offer a cross-service position. Only near the start of an
   * episode: halfway through, a note about another service is noise.
   */
  function decideCrossServiceOffer(ctx, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    if (!isNum(ctx.currentTime) || ctx.currentTime > o.crossOfferWithinSec) {
      return { action: 'none', reason: 'not-at-the-start' };
    }
    const match = findCrossService(ctx.entries || {}, ctx, o);
    if (!match) return { action: 'none', reason: 'no-match' };
    return { action: 'offer', entry: match, targetSec: Math.max(0, Math.round(match.time - o.rewindSec)) };
  }

  function normalizeTitle(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/^watch\s+/, '')
      .replace(/\s*[|\u2013\u2014-]\s*netflix.*$/, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return h ? h + ':' + pad(m) + ':' + pad(r) : m + ':' + pad(r);
  }

  function describe(entry) {
    if (!entry) return '';
    const parts = [];
    if (entry.showTitle) parts.push(entry.showTitle);
    if (entry.epLabel) parts.push(entry.epLabel);
    return parts.join(' - ');
  }


  // What the popup says about the current tab. Pure, so every branch can be
  // tested without a browser: it is the line that tells him whether Athar can
  // still see Netflix's player.
  function describeStatus(status, tabUrl, now) {
    const t = typeof now === 'number' ? now : Date.now();
    if (!tabUrl || !/netflix\.com|primevideo\.com|amazon\.[a-z.]+/.test(String(tabUrl))) {
      return { kind: 'idle', text: 'Not a video page',
        hint: 'Open Netflix or Prime Video, start something, then open this popup again.' };
    }
    if (!status) {
      return { kind: 'warn', text: 'Nothing reported yet',
        hint: 'Reload the Netflix tab. If this stays empty, Athar is not running on it.' };
    }
    const sameUrl = status.url && tabUrl &&
      String(status.url).split('?')[0] === String(tabUrl).split('?')[0];
    const age = t - (status.ts || 0);
    if (!sameUrl && age > 20000) {
      return { kind: 'idle', text: 'This is a different page',
        hint: 'Athar last reported from ' + shortPath(status.url) + '.' };
    }
    if (age > 60000) {
      return { kind: 'warn', text: 'No report for a minute',
        hint: 'Reload the Netflix tab to wake Athar up on this page.' };
    }
    if (status.mode === 'watching') {
      return { kind: 'ok', text: 'Player found',
        hint: 'Athar can see the video and is saving your place.' };
    }
    if (status.mode === 'handover') {
      return { kind: 'idle', text: 'Episode changing',
        hint: 'Waiting for Netflix to finish swapping episodes. Nothing is saved during the swap.' };
    }
    if (status.mode === 'player-not-found') {
      return { kind: 'warn', text: 'Player not found on this page',
        hint: 'The page loaded but the player was not there. On a watch page that means Netflix changed something and Athar needs an update.' };
    }
    if (status.mode === 'adapter-unreachable') {
      return { kind: 'bad', text: 'Athar cannot reach the player',
        hint: 'Netflix has changed how its player is reachable. Quote this line when reporting a break.' };
    }
    if (status.mode === 'unidentified') {
      return { kind: 'warn', text: 'Cannot identify this episode yet',
        hint: 'Athar is on ' + (status.serviceLabel || 'this service') +
          ' but could not read an episode id from the page, so it is saving nothing here rather than guessing.' };
    }
    if (status.mode === 'not-a-watch-page') {
      return { kind: 'idle', text: 'Not playing anything',
        hint: 'Athar only works on a Netflix watch page.' };
    }
    return { kind: 'idle', text: 'Waiting', hint: '' };
  }

  function shortPath(u) {
    if (!u) return 'an unknown page';
    try {
      const url = new URL(u);
      return url.pathname.length > 40 ? url.pathname.slice(0, 40) + '...' : url.pathname;
    } catch (e) {
      return 'an unknown page';
    }
  }

  return {
    DEFAULTS: DEFAULTS,
    describeStatus: describeStatus,
    entryKey: entryKey,
    migrateEntries: migrateEntries,
    nextEpisodeFor: nextEpisodeFor,
    seasonNote: seasonNote,
    groupForPopup: groupForPopup,
    statsFor: statsFor,
    normalizeShowTitle: normalizeShowTitle,
    findCrossService: findCrossService,
    decideCrossServiceOffer: decideCrossServiceOffer,
    idsAgree: idsAgree,
    isFinished: isFinished,
    decideRestore: decideRestore,
    decideSave: decideSave,
    mergeEntry: mergeEntry,
    prune: prune,
    mostRecentUnfinished: mostRecentUnfinished,
    pickForTitlePage: pickForTitlePage,
    normalizeTitle: normalizeTitle,
    formatTime: formatTime,
    describe: describe
  };
});
