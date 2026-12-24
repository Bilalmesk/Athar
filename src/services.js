/*
 * Athar - the services it knows about, and how each one names a thing.
 *
 * Within one service a position is keyed by that service's own episode id, which
 * is exact and can never collide. Across services nothing survives the move
 * except the show's name and the season and episode numbers, so a match there is
 * a guess and is always offered, never taken.
 *
 * Adding a service means adding one entry here plus, if it needs the player's
 * internals, one branch in adapter.js. Do not add a service here that has not
 * been seen working: an entry that silently finds nothing is worse than no entry.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else { root.Athar = root.Athar || {}; root.Athar.services = mod; }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function hostOf(loc) {
    return String((loc && loc.hostname) || '').toLowerCase();
  }

  function pathOf(loc) {
    return String((loc && loc.pathname) || '');
  }

  function query(loc) {
    try { return new URLSearchParams((loc && loc.search) || ''); } catch (e) { return new URLSearchParams(''); }
  }

  // --- Netflix ------------------------------------------------------------
  // The id in /watch/<digits> is per episode. The show, season and episode come
  // from adapter.js, which runs in the page's own world and can read the player.
  const netflix = {
    id: 'netflix',
    label: 'Netflix',
    bridge: true,
    watchId: function (loc) {
      const m = /^\/watch\/(\d+)/.exec(pathOf(loc));
      return m ? m[1] : null;
    },
    titleId: function (loc) {
      const m = /^\/title\/(\d+)/.exec(pathOf(loc));
      return m ? m[1] : null;
    }
  };

  // --- Prime Video --------------------------------------------------------
  // Every episode has its own ASIN, so the ASIN is the episode id. Prime does
  // not expose season and episode numbers in a stable place we can read from a
  // content script, so they are read from the page title, which usually carries
  // them ("Watch SEAL Team Season 1 Episode 4 | Prime Video", or "S1 E4").
  // When they cannot be read the identity comes back without them and a
  // cross-service match is refused rather than approximated.
  const prime = {
    id: 'prime',
    label: 'Prime Video',
    bridge: false,
    watchId: function (loc) {
      const detail = /\/detail\/([A-Z0-9]{10,})/i.exec(pathOf(loc));
      if (detail) return detail[1].toUpperCase();
      const asin = query(loc).get('asin');
      return asin ? asin.toUpperCase() : null;
    },
    titleId: function () { return null; },
    // Read from the page, since there is no player API to ask.
    identify: function (doc, loc) {
      const title = String((doc && doc.title) || '');
      const parsed = parseTitleNumbers(title);
      return {
        videoId: prime.watchId(loc),
        showTitle: parsed.showTitle,
        season: parsed.season,
        episode: parsed.episode,
        epLabel: parsed.epLabel,
        isEpisode: parsed.season != null && parsed.episode != null
      };
    }
  };

  // "Watch SEAL Team Season 1 Episode 4 | Prime Video"
  // "SEAL Team S1 E4"   "SEAL Team S01E04 - The Thing"   "SEAL Team 1x04"
  function parseTitleNumbers(raw) {
    let t = String(raw || '')
      .replace(/^\s*watch\s+/i, '')
      .replace(/\s*[|\u2013\u2014-]\s*(prime video|amazon|netflix).*$/i, '')
      .trim();

    let season = null, episode = null, epLabel = '';

    const sxe = /^(.*?)[\s,\-:]*\bS(\d{1,2})\s*[:\s]*E(\d{1,3})\b(.*)$/i.exec(t);
    const long = /^(.*?)[\s,\-:]*\bseason\s+(\d{1,2})\s*,?\s*(?:episode|ep\.?)\s+(\d{1,3})\b(.*)$/i.exec(t);
    const nxn = /^(.*?)[\s,\-:]*\b(\d{1,2})\s*x\s*(\d{1,3})\b(.*)$/i.exec(t);

    const m = sxe || long || nxn;
    if (m) {
      season = parseInt(m[2], 10);
      episode = parseInt(m[3], 10);
      const show = m[1].replace(/[\s,\-:]+$/, '').trim();
      const rest = (m[4] || '').replace(/^[\s,\-:\u2013\u2014]+/, '').trim();
      epLabel = 'S' + season + ':E' + episode + (rest ? ' ' + rest : '');
      return { showTitle: show, season: season, episode: episode, epLabel: epLabel };
    }

    return { showTitle: t, season: null, episode: null, epLabel: '' };
  }

  const ALL = [netflix, prime];

  function forHost(loc) {
    const host = hostOf(loc);
    for (let i = 0; i < ALL.length; i++) {
      const s = ALL[i];
      if (s.id === 'netflix' && /(^|\.)netflix\.com$/.test(host)) return s;
      if (s.id === 'prime' && /(^|\.)(primevideo\.com|amazon\.[a-z.]+)$/.test(host)) return s;
    }
    return null;
  }

  function byId(id) {
    for (let i = 0; i < ALL.length; i++) if (ALL[i].id === id) return ALL[i];
    return null;
  }

  function labelOf(id) {
    const s = byId(id);
    return s ? s.label : id;
  }

  return {
    all: ALL,
    forHost: forHost,
    byId: byId,
    labelOf: labelOf,
    parseTitleNumbers: parseTitleNumbers,
    netflix: netflix,
    prime: prime
  };
});
