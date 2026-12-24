/*
 * Athar - the services it knows about, and how each one names an episode.
 *
 * One entry per service, one interface. Adding a service should touch this file
 * and nothing else: the store, the popup and the content script all work from
 * this table, so there is no per-service branch anywhere in the logic.
 *
 * The interface a service has to provide:
 *   id        short name, used in storage keys ("netflix:81000002")
 *   label     what a person calls it
 *   status    'verified'      loaded against the real player and a real episode
 *             'experimental'  written from the service's URL shape, not yet seen
 *                             working. It writes nothing it has not identified.
 *             'unsupported'   known to exist, deliberately not shipped
 *   hosts     which hostnames it claims
 *   watch     path patterns that capture a stable per-episode id
 *   bridge    true only when the service needs its player's internals (Netflix)
 *   identify  optional extra identity reading; defaults to the page title
 *
 * The id comes from the URL wherever the URL carries one, because an id is an
 * identity and a page title is a display string. Season and episode come from
 * the title, and a cross-service match is refused when they are missing.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else { root.Athar = root.Athar || {}; root.Athar.services = mod; }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function pathOf(loc) { return String((loc && loc.pathname) || ''); }
  function searchOf(loc) { return String((loc && loc.search) || ''); }
  function hostOf(loc) { return String((loc && loc.hostname) || '').toLowerCase(); }

  // "Watch SEAL Team Season 1 Episode 4 | Prime Video"
  // "SEAL Team S1 E4"   "SEAL Team S01E04 - The Thing"   "SEAL Team 1x04"
  function parseTitleNumbers(raw) {
    let t = String(raw || '')
      .replace(/^\s*watch\s+/i, '')
      .replace(/\s*[|\u2013\u2014-]\s*(prime video|amazon|netflix|disney\+?|hulu|max|peacock|paramount\+?|apple tv\+?|crunchyroll|tubi|shahid|starzplay|osn\+?)\s*$/i, '')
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

  // Every entry below reads the id from the path, never from the title. Where a
  // service has no id in the path that Athar can trust, it is listed as
  // unsupported rather than shipped with a matcher that would never fire.
  const TABLE = [
    {
      id: 'netflix', label: 'Netflix', status: 'verified', bridge: true,
      hosts: /^(www\.)?netflix\.com$/,
      watch: [/^\/watch\/(\d+)/],
      title: [/^\/title\/(\d+)/]
    },
    {
      id: 'prime', label: 'Prime Video', status: 'experimental',
      hosts: /^(www\.)?(primevideo\.com|amazon\.[a-z.]+)$/,
      watch: [/\/detail\/([A-Z0-9]{10,})/i, /\/gp\/video\/detail\/([A-Z0-9]{10,})/i]
    },
    {
      id: 'disney', label: 'Disney+', status: 'experimental',
      hosts: /^(www\.)?disneyplus\.com$/,
      watch: [/\/(?:video|play)\/([0-9a-f-]{16,})/i]
    },
    {
      id: 'max', label: 'Max', status: 'experimental',
      hosts: /^(www\.|play\.)?(max\.com|hbomax\.com)$/,
      watch: [/\/video\/watch\/([0-9a-f-]{16,})/i, /\/video\/([0-9a-f-]{16,})/i]
    },
    {
      id: 'hulu', label: 'Hulu', status: 'experimental',
      hosts: /^(www\.)?hulu\.com$/,
      watch: [/\/watch\/([0-9a-f-]{16,})/i]
    },
    {
      id: 'appletv', label: 'Apple TV+', status: 'experimental',
      hosts: /^tv\.apple\.com$/,
      watch: [/\/umc\.cmc\.([a-z0-9]+)/i]
    },
    {
      id: 'paramount', label: 'Paramount+', status: 'experimental',
      hosts: /^(www\.)?paramountplus\.com$/,
      watch: [/\/shows\/video\/(\d+)/i, /\/video\/([a-z0-9-]{6,})/i]
    },
    {
      id: 'peacock', label: 'Peacock', status: 'experimental',
      hosts: /^(www\.)?peacocktv\.com$/,
      watch: [/\/playback\/(?:vod|live)\/([a-z0-9-]{6,})/i, /\/watch\/asset\/([a-z0-9-]{6,})/i]
    },
    {
      id: 'crunchyroll', label: 'Crunchyroll', status: 'experimental',
      hosts: /(^|\.)crunchyroll\.com$/,
      watch: [/\/watch\/([A-Z0-9]{6,})/i]
    },
    {
      id: 'tubi', label: 'Tubi', status: 'experimental',
      hosts: /^(www\.)?tubitv\.com$/,
      watch: [/\/movies\/(\d+)/, /\/tv-shows\/[^/]+\/[^/]+\/(\d+)/]
    },
    {
      id: 'shahid', label: 'Shahid', status: 'experimental',
      hosts: /(^|\.)shahid\.mbc\.net$/,
      watch: [/\/(?:episode|movie)\/([^/?#]+)/i]
    },
    {
      id: 'hianime', label: 'HiAnime', status: 'experimental',
      hosts: /(^|\.)hianime\.[a-z]+$/,
      watch: [/\/watch\/([^/?#]+)/i]
    },
    {
      id: 'filmzie', label: 'Filmzie', status: 'experimental',
      hosts: /(^|\.)filmzie\.com$/,
      watch: [/\/(?:movie|watch)\/([^/?#]+)/i]
    },
    {
      id: 'brocoflix', label: 'Brocoflix', status: 'experimental',
      hosts: /(^|\.)brocoflix\.lat$/,
      watch: [/\/(?:movie|watch)\/([^/?#]+)/i]
    },
    {
      id: 'plex', label: 'Plex', status: 'unsupported',
      hosts: /(^|\.)plex\.tv$/,
      reason: 'the player URL is in the fragment (#!), not the path, so the episode id cannot be read from the page URL'
    },
    {
      id: 'osn', label: 'OSN+', status: 'unsupported',
      hosts: /(^|\.)osnplus\.com$/,
      reason: 'the episode URL shape could not be confirmed, and a matcher that never fires is worse than none'
    },
    {
      id: 'starzplay', label: 'Starzplay', status: 'unsupported',
      hosts: /(^|\.)starzplay\.com$/,
      reason: 'the episode URL shape could not be confirmed, and a matcher that never fires is worse than none'
    }
  ];

  function matchId(service, loc) {
    const p = pathOf(loc);
    const patterns = service.watch || [];
    for (let i = 0; i < patterns.length; i++) {
      const m = patterns[i].exec(p);
      if (m) return String(m[1]).toUpperCase();
    }
    return null;
  }

  function identify(service, doc, loc) {
    const id = matchId(service, loc);
    const parsed = parseTitleNumbers(doc && doc.title);
    return {
      videoId: id,
      showTitle: parsed.showTitle,
      season: parsed.season,
      episode: parsed.episode,
      epLabel: parsed.epLabel,
      isEpisode: parsed.season != null && parsed.episode != null
    };
  }

  const ALL = TABLE.map(function (s) {
    return {
      id: s.id,
      label: s.label,
      status: s.status,
      reason: s.reason || '',
      bridge: !!s.bridge,
      hosts: s.hosts,
      watchId: function (loc) {
        return s.status === 'unsupported' ? null : matchId(s, loc);
      },
      titleId: function (loc) {
        const patterns = s.title || [];
        const p = pathOf(loc);
        for (let i = 0; i < patterns.length; i++) {
          const m = patterns[i].exec(p);
          if (m) return String(m[1]);
        }
        return null;
      },
      identify: function (doc, loc) { return identify(s, doc, loc); }
    };
  });

  function forHost(loc) {
    const host = hostOf(loc);
    for (let i = 0; i < ALL.length; i++) {
      if (ALL[i].hosts.test(host)) return ALL[i];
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

  function statusOf(id) {
    const s = byId(id);
    return s ? s.status : 'unknown';
  }

  return {
    all: ALL,
    forHost: forHost,
    byId: byId,
    labelOf: labelOf,
    statusOf: statusOf,
    parseTitleNumbers: parseTitleNumbers,
    netflix: byId('netflix'),
    prime: byId('prime')
  };
});
