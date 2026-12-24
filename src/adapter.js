/*
 * ===========================================================================
 *  THE NETFLIX-SPECIFIC FILE. This is the only file that knows anything about
 *  how Netflix's player is put together. If Netflix changes its player and
 *  Athar stops working, the fix belongs here and nowhere else.
 * ===========================================================================
 *
 *  RULE, and do not optimise it away:
 *  Nothing is saved and nothing is restored unless the URL's video id and
 *  getMovieId() agree.
 *
 *  On a "next episode" change Netflix updates the URL first and swaps the
 *  player a moment later, and during that moment the player still reports the
 *  PREVIOUS episode's movie id. Either id alone is therefore untrustworthy
 *  during the handover. Requiring both to agree turns that window into two
 *  seconds of doing nothing, instead of resuming him in the wrong episode,
 *  which would be worse than not resuming at all.
 *
 *  Two other things this file is careful about:
 *  - Seeking is done through player.seek(ms) only. Writing video.currentTime
 *    makes Netflix throw M7375 and break playback. Never do it.
 *  - getCurrentTime() and seek() are in milliseconds. The rest of Athar works
 *    in seconds, so the conversion happens here and only here.
 *
 *  This file runs in the page's own JavaScript world, because that is where
 *  `window.netflix` lives; an ordinary content script cannot see it. It holds
 *  no storage and makes no decisions: it answers questions and moves the
 *  player when asked. Everything else lives in content.js.
 */
(function () {
  'use strict';

  if (window.__atharAdapterLoaded) return;
  window.__atharAdapterLoaded = true;

  const REQ = 'athar:req';
  const RES = 'athar:res';

  function playerApi() {
    try {
      const app = window.netflix && window.netflix.appContext;
      const api = app && app.state && app.state.playerApp && app.state.playerApp.getAPI();
      return (api && api.videoPlayer) || null;
    } catch (e) {
      return null;
    }
  }

  // Netflix keeps more than one player session around (the main one plus
  // previews). Prefer a session whose id looks like a watch session and take
  // the newest, which is what the projects that talk to this API do.
  function currentSession() {
    const vp = playerApi();
    if (!vp) return null;
    let ids = [];
    try {
      ids = (vp.getAllPlayerSessionIds && vp.getAllPlayerSessionIds()) || [];
    } catch (e) {
      return null;
    }
    if (!ids.length) return null;
    const watch = ids.filter(function (id) { return String(id).indexOf('watch') !== -1; });
    const id = watch.length ? watch[watch.length - 1] : ids[ids.length - 1];
    try {
      return vp.getVideoPlayerBySessionId(id) || null;
    } catch (e) {
      return null;
    }
  }

  function safe(fn, fallback) {
    try {
      const v = fn();
      return v === undefined || v === null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function movieId() {
    const p = currentSession();
    if (!p) return null;
    const id = safe(function () { return p.getMovieId(); }, null);
    return id ? String(id) : null;
  }

  // The player's own metadata object, when this Netflix build still exposes
  // it. Treated as a bonus: it can be missing while the page is still loading,
  // and the label fallback below is what covers that.
  function playerMetadata(movieIdStr) {
    const out = { title: '', isEpisode: false, season: null, episode: null };
    try {
      const api = window.netflix.appContext.state.playerApp.getAPI();
      const fn = api.getVideoMetadataByVideoId;
      if (typeof fn !== 'function' || !movieIdStr) return out;
      const meta = fn.call(api, movieIdStr);
      const video = meta && meta.getCurrentVideo ? meta.getCurrentVideo() : null;
      if (!video) return out;
      out.title = String(safe(function () { return video.getTitle(); }, '') || '');
      out.isEpisode = safe(function () { return video.isEpisodic(); }, false) === true;
      const season = safe(function () { return video.getSeason(); }, null);
      const seq = season && season._season && season._season.seq;
      out.season = typeof seq === 'number' ? seq : null;
      const ep = safe(function () { return video.getEpisodeNumber(); }, null);
      out.episode = typeof ep === 'number' ? ep : null;
    } catch (e) { /* metadata is optional */ }
    return out;
  }

  // A middle layer: Netflix's own page state, when it carries the title. The
  // exact shape of this object is not something Netflix documents and it has
  // moved before, so it is read defensively and only used for the show name.
  // It sits between the player's metadata and the header text on purpose: each
  // layer covers the one above it going quiet.
  function pageStateTitle() {
    try {
      const rc = window.netflix && window.netflix.reactContext;
      const model = rc && rc.models && rc.models.videoMetadata;
      const data = model && model.data;
      const video = data && data.video;
      const title = video && (video.title || video.name);
      return typeof title === 'string' ? title.trim() : '';
    } catch (e) {
      return '';
    }
  }

  // Fallback label, read from the player header. Netflix puts the show and the
  // episode in sibling elements, and when they sit inline their text is glued
  // together with no separator, so read the children separately.
  function domLabel() {
    const out = { title: '', epLabel: '' };
    let host = null;
    try {
      host = document.querySelector('[data-uia="video-title"]');
    } catch (e) { host = null; }

    if (host) {
      const inner = host.querySelector('h4, h3') || host;
      const pieces = [];
      const kids = inner.children || [];
      for (let i = 0; i < kids.length; i++) {
        const t = (kids[i].textContent || '').replace(/\s+/g, ' ').trim();
        if (t) pieces.push(t);
      }
      if (pieces.length >= 2) {
        out.title = pieces[0];
        out.epLabel = pieces.slice(1).join(' ');
      } else {
        const whole = (inner.textContent || '').replace(/\s+/g, ' ').trim();
        const m = /^(.*?)((?:S\d+\s*:?\s*)?E\d+[\s\S]*)$/i.exec(whole);
        if (m && m[1].trim() && m[2].trim()) {
          out.title = m[1].trim();
          out.epLabel = m[2].trim();
        } else {
          out.title = whole;
        }
      }
    }

    if (!out.title) {
      out.title = pageStateTitle();
    }

    if (!out.title) {
      out.title = String(document.title || '')
        .replace(/^Watch\s+/i, '')
        .replace(/\s*[|\u2013\u2014-]\s*Netflix.*$/i, '')
        .trim();
    }
    return out;
  }

  function videoElement() {
    try {
      const vids = document.querySelectorAll('video');
      let best = null, bestScore = -1;
      for (let i = 0; i < vids.length; i++) {
        const v = vids[i], score = 0;
        if (!v.isConnected) continue;
        let s = score;
        if (v.getAttribute('data-uia') === 'video-canvas') s += 1000;
        if (v.closest('[data-uia="player"], [class*=player], [class*=watch-video]')) s += 100;
        if (v.videoWidth > 0) s += 20;
        if (!v.paused && v.readyState >= 2) s += 10;
        if (s > bestScore) { bestScore = s; best = v; }
      }
      return best;
    } catch (e) {
      return null;
    }
  }

  // Cheap probe for the once-a-second tick: same player and video checks, no
  // metadata lookup and no DOM header read.
  function probeLight() {
    const p = currentSession();
    const v = videoElement();
    const id = p ? safe(function () { return p.getMovieId(); }, null) : null;
    return {
      found: !!(p && v),
      hasPlayer: !!p,
      hasVideo: !!v,
      movieId: id ? String(id) : null,
      readyState: v ? v.readyState : 0,
      duration: v && isFinite(v.duration) ? v.duration : 0,
      currentTime: v && isFinite(v.currentTime) ? v.currentTime : 0,
      paused: v ? v.paused : true,
      seeking: v ? v.seeking : false,
      metadata: null
    };
  }

  // The next episode's id, when the page is offering one. Netflix's player puts
  // a "next episode" control in front of the viewer as an episode ends, and the
  // id behind it is the only offline way to know what comes next before Athar
  // has ever seen that episode.
  //
  // Read by what the control says, not by a class name: the text has to mention
  // a next episode. If the control also carries an S/E marker it is returned
  // with the id, and the caller requires it to match the episode after this one
  // before using it. No marker, no use: a wrong next episode is the same failure
  // as a wrong resume.
  function nextEpisodeFromPage() {
    try {
      const anchors = document.querySelectorAll('a[href*="/watch/"]');
      for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i];
        const href = a.getAttribute('href') || '';
        const m = /\/watch\/(\d+)/.exec(href);
        if (!m) continue;
        const text = ((a.getAttribute('aria-label') || '') + ' ' + (a.textContent || ''))
          .replace(/\s+/g, ' ').trim();
        if (!/next episode|next up|play next/i.test(text)) continue;
        return { videoId: m[1], label: cleanNextLabel(text) };
      }
    } catch (e) { /* the page is allowed to be mid-render */ }
    return null;
  }

  function cleanNextLabel(text) {
    const t = String(text || '')
      .replace(/next episode|next up|play next/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return t.length > 70 ? t.slice(0, 70).trim() : t;
  }

  function probe() {
    const p = currentSession();
    const v = videoElement();
    const id = movieId();
    const meta = playerMetadata(id);
    const dom = domLabel();

    let epLabel = dom.epLabel;
    if (!epLabel && meta.season != null && meta.episode != null) {
      epLabel = 'S' + meta.season + ':E' + meta.episode;
    }

    return {
      found: !!(p && v),
      hasPlayer: !!p,
      hasVideo: !!v,
      movieId: id,
      readyState: v ? v.readyState : 0,
      duration: v && isFinite(v.duration) ? v.duration : 0,
      currentTime: v && isFinite(v.currentTime) ? v.currentTime : 0,
      paused: v ? v.paused : true,
      seeking: v ? v.seeking : false,
      next: nextEpisodeFromPage(),
      metadata: {
        title: meta.title || dom.title || '',
        epLabel: epLabel,
        season: meta.season,
        episode: meta.episode,
        isEpisode: meta.isEpisode || !!dom.epLabel
      }
    };
  }

  function seekSec(seconds) {
    const p = currentSession();
    if (!p) return { ok: false, reason: 'no-player-session' };
    if (typeof p.seek !== 'function') return { ok: false, reason: 'no-seek-method' };
    const ms = Math.max(0, Math.round(Number(seconds) * 1000));
    if (!isFinite(ms)) return { ok: false, reason: 'bad-target' };
    try {
      p.seek(ms);
      return { ok: true, ms: ms };
    } catch (e) {
      return { ok: false, reason: 'seek-threw: ' + (e && e.message) };
    }
  }

  function handle(op, args) {
    if (op === 'probe') return probe();
    if (op === 'light') return probeLight();
    if (op === 'seek') return seekSec(args && args.sec);
    if (op === 'ping') return { ok: true, hasPlayer: !!currentSession() };
    return { error: 'unknown-op' };
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__athar !== REQ) return;
    let result;
    try {
      result = { ok: true, data: handle(d.op, d.args) };
    } catch (e) {
      result = { ok: false, error: String((e && e.message) || e) };
    }
    result.__athar = RES;
    result.id = d.id;
    result.token = d.token;
    try {
      window.postMessage(result, window.location.origin);
    } catch (e) { /* never throw into the page */ }
  });
})();
