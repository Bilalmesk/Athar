/*
 * Athar - the wiring: when to ask, when to save, when to move the player.
 *
 * This file never touches a Netflix object. It reads plain <video> numbers from
 * the adapter's probe, decides with policy.js, stores with store.js and draws
 * with ui.js. The Netflix-specific knowledge lives in adapter.js only.
 *
 * Two rules it enforces on every tick:
 *   - no save and no restore unless the URL's video id and the player's movie
 *     id agree (see the note at the top of adapter.js);
 *   - one restore per episode per page load. After that it never moves the
 *     player again on its own, so it cannot fight him.
 */
(function () {
  'use strict';

  const policy = window.Athar.policy;
  const storeMod = window.Athar.store;
  const ui = window.Athar.ui;
  const services = window.Athar.services;

  // Which service this tab is. Everything below is written once and works for
  // each of them; the differences live in services.js and, for a service that
  // needs the player's internals, in adapter.js.
  const service = services.forHost(location);

  const TICK_MS = 1000;
  const FULL_PROBE_EVERY_MS = 10000;
  const ADAPTER_TIMEOUT_MS = 2000;
  const VERIFY_DELAY_MS = 1200;
  const VERIFY_TOLERANCE_SEC = 5;
  const MAX_SEEK_TRIES = 3;
  const USER_MOVE_GRACE_MS = 8000;

  const store = storeMod.create({
    prune: function (entries) { return policy.prune(entries, Date.now()); },
    normalize: function (entries) { return policy.migrateEntries(entries); }
  });

  /* ---------------------------------------------------------------- bridge */

  const TOKEN = Math.random().toString(36).slice(2) + Date.now().toString(36);
  let seq = 0;
  const pending = new Map();

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__athar !== 'athar:res' || d.token !== TOKEN) return;
    const p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    clearTimeout(p.timer);
    if (d.ok) p.resolve(d.data); else p.reject(new Error(d.error || 'adapter-error'));
  });

  function ask(op, args, timeoutMs) {
    const id = ++seq;
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        pending.delete(id);
        reject(new Error('adapter-timeout'));
      }, timeoutMs || ADAPTER_TIMEOUT_MS);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      window.postMessage({
        __athar: 'athar:req', id: id, token: TOKEN, op: op, args: args || {}
      }, window.location.origin);
    });
  }

  /* ----------------------------------------------------------- page shape */

  function watchId() {
    return service ? service.watchId(location) : null;
  }

  function titleId() {
    return service && service.titleId ? service.titleId(location) : null;
  }

  function entryKeyFor(videoId) {
    return service ? policy.entryKey(service.id, videoId) : null;
  }

  function isNum(n) { return typeof n === 'number' && isFinite(n); }

  // For a service without a player bridge: the biggest connected <video> on the
  // page is the one playing.
  function domVideo() {
    let best = null, bestArea = -1;
    try {
      const vids = document.querySelectorAll('video');
      for (let i = 0; i < vids.length; i++) {
        const v = vids[i];
        if (!v.isConnected) continue;
        const r = v.getBoundingClientRect ? v.getBoundingClientRect() : { width: 0, height: 0 };
        const area = (r.width || 0) * (r.height || 0) + (v.videoWidth || 0);
        if (area > bestArea) { bestArea = area; best = v; }
      }
    } catch (e) { return null; }
    return best;
  }

  function probeDom(full) {
    const v = domVideo();
    const ident = (service && service.identify) ? service.identify(document, location) : {};
    const id = ident.videoId || null;
    return {
      found: !!(v && id),
      hasPlayer: !!v,
      hasVideo: !!v,
      movieId: id,
      readyState: v ? v.readyState : 0,
      duration: v && isFinite(v.duration) ? v.duration : 0,
      currentTime: v && isFinite(v.currentTime) ? v.currentTime : 0,
      paused: v ? v.paused : true,
      seeking: v ? v.seeking : false,
      metadata: full ? {
        title: ident.showTitle || '',
        epLabel: ident.epLabel || '',
        season: isNum(ident.season) ? ident.season : null,
        episode: isNum(ident.episode) ? ident.episode : null,
        isEpisode: !!ident.isEpisode
      } : null
    };
  }

  function probeOnce(full) {
    if (service && service.bridge) return ask(full ? 'probe' : 'light', {});
    return Promise.resolve(probeDom(full));
  }

  function seekTo(sec) {
    if (service && service.bridge) return ask('seek', { sec: sec });
    const v = domVideo();
    if (!v) return Promise.resolve({ ok: false, reason: 'no-video' });
    try {
      v.currentTime = Math.max(0, Number(sec) || 0);
      return Promise.resolve({ ok: true });
    } catch (e) {
      return Promise.resolve({ ok: false, reason: String((e && e.message) || e) });
    }
  }

  // Netflix is a single-page app: the URL changes without a page load, so the
  // URL is watched rather than trusted once.
  let lastHref = location.href;
  function hrefChanged() {
    if (location.href === lastHref) return false;
    lastHref = location.href;
    return true;
  }

  /* ------------------------------------------------------------ the state */

  const state = {
    videoId: null,
    videoSince: 0,
    lastSaveAt: 0,
    lastFullProbeAt: 0,
    prev: null,
    meta: { videoId: null, metadata: null },
    lastStatusAt: 0,
    restore: { key: null, phase: 'pending', tries: 0, target: 0, preSeekTime: 0, seekAt: 0, userMoved: false, inFlight: false },
    adapterOk: null
  };

  function writeStatus(extra) {
    const now = Date.now();
    if (!extra && now - state.lastStatusAt < 10000) return;
    state.lastStatusAt = now;
    const s = Object.assign({
      ts: now,
      url: location.href,
      watchId: watchId(),
      titleId: titleId(),
      adapterOk: state.adapterOk,
      service: service ? service.id : null,
      serviceLabel: service ? service.label : null,
      videoId: state.videoId,
      restorePhase: state.restore.phase
    }, extra || {});
    store.setStatus(s);
  }

  /* -------------------------------------------------------------- restore */

  function resetRestore(videoId) {
    state.restore = {
      key: videoId, phase: 'pending', tries: 0, target: 0,
      preSeekTime: 0, seekAt: 0, userMoved: false, inFlight: false
    };
  }

  function considerRestore(probe) {
    const r = state.restore;
    const videoId = probe.movieId;
    if (r.key !== videoId) resetRestore(videoId);
    if (r.phase !== 'pending') return;
    if (r.userMoved) { r.phase = 'done'; return; }
    // A seek is already in flight, or already being verified. verifyRestore
    // owns the decision until it lands, otherwise the next tick would see the
    // new position, call it "already there" and swallow the confirmation.
    if (r.tries > 0) return;
    if (probe.seeking) return;
    if (!(probe.duration > 0)) return;
    if (r.inFlight) return;
    r.inFlight = true;

    store.get(entryKeyFor(videoId)).then(function (entry) {
      r.inFlight = false;
      if (!entry) {
        // Nothing of his own on this service for this episode. This is where a
        // position from another service is offered, never taken.
        const meta = state.meta.videoId === videoId ? state.meta.metadata : null;
        if (!meta || !isNum(meta.season) || !isNum(meta.episode)) return; // wait for a full probe
        r.phase = 'done';
        considerCrossService(probe, meta);
        return;
      }
      const decision = policy.decideRestore(entry, {
        now: Date.now(),
        currentTime: probe.currentTime,
        duration: probe.duration
      });

      if (decision.action === 'none') {
        r.phase = 'done';
        writeStatus({ lastRestore: decision.reason });
        return;
      }

      if (decision.action === 'offer') {
        r.phase = 'done';
        ui.offerResume({
          timeText: policy.formatTime(decision.targetSec),
          onAccept: function () { jumpTo(decision.targetSec, probe.currentTime); }
        });
        return;
      }

      attemptSeek(decision.targetSec, probe.currentTime);
    }).catch(function () { r.inFlight = false; });
  }

  function considerCrossService(probe, meta) {
    if (!service) return;
    store.readAll().then(function (doc) {
      const decision = policy.decideCrossServiceOffer({
        entries: doc.entries,
        service: service.id,
        videoId: probe.movieId,
        normShow: policy.normalizeShowTitle(meta.title || ''),
        season: isNum(meta.season) ? meta.season : null,
        episode: isNum(meta.episode) ? meta.episode : null,
        currentTime: probe.currentTime,
        now: Date.now()
      });

      if (decision.action !== 'offer') {
        writeStatus({ crossOffer: decision.reason });
        return;
      }

      const from = decision.entry;
      ui.offerCrossService({
        label: policy.describe(from) || from.showTitle || 'that episode',
        timeText: policy.formatTime(from.time),
        sourceLabel: services.labelOf(from.service),
        onAccept: function () { jumpTo(decision.targetSec, probe.currentTime); }
      });
      writeStatus({ crossOffer: 'offered', from: from.service, at: from.time });
    }).catch(function () {});
  }

  function attemptSeek(targetSec, fromTime) {
    const r = state.restore;
    if (r.tries === 0) r.preSeekTime = fromTime;
    r.tries += 1;
    r.target = targetSec;
    r.seekAt = Date.now();

    seekTo(targetSec).then(function (res) {
      if (!res || !res.ok) {
        if (r.tries >= MAX_SEEK_TRIES) {
          r.phase = 'done';
          writeStatus({ lastRestore: 'seek-failed', seekReason: (res && res.reason) || 'unknown' });
        } else {
          setTimeout(function () { verifyRestore(r.key, targetSec); }, VERIFY_DELAY_MS);
        }
        return;
      }
      setTimeout(function () { verifyRestore(r.key, targetSec); }, VERIFY_DELAY_MS);
    }).catch(function (err) {
      r.phase = 'done';
      writeStatus({ lastRestore: 'adapter-unreachable', error: String(err && err.message) });
    });
  }

  function verifyRestore(videoId, targetSec) {
    const r = state.restore;
    if (r.phase === 'done' || r.key !== videoId) return;
    if (Date.now() - r.seekAt > 20000) {
      r.phase = 'done';
      writeStatus({ lastRestore: 'unconfirmed-timeout' });
      return;
    }

    probeOnce(true).then(function (probe) {
      if (!probe) return;
      if (probe.movieId !== videoId) {
        // Mid-handover: the player is not on this episode yet. Look again.
        setTimeout(function () { verifyRestore(videoId, targetSec); }, 1500);
        return;
      }
      if (Math.abs(probe.currentTime - targetSec) <= VERIFY_TOLERANCE_SEC) {
        r.phase = 'done';
        showResumed(targetSec, r.preSeekTime, videoId);
        writeStatus({ lastRestore: 'restored', restoredTo: targetSec });
        return;
      }
      if (r.tries < MAX_SEEK_TRIES) {
        attemptSeek(targetSec, probe.currentTime);
      } else {
        r.phase = 'done';
        writeStatus({ lastRestore: 'unconfirmed', wanted: targetSec, saw: probe.currentTime });
      }
    }).catch(function () {
      r.phase = 'done';
    });
  }

  function showResumed(targetSec, preSeekTime, videoId) {
    ui.showResumed({
      timeText: policy.formatTime(targetSec),
      onUndo: function () {
        seekTo(Math.max(0, preSeekTime)).catch(function () {});
      },
      onStartOver: function () {
        seekTo(0).catch(function () {});
        store.remove(entryKeyFor(videoId)).then(function () {
          ui.showNote('Starting over. Athar cleared its position for this episode.');
        });
      }
    });
  }

  // He accepted the offer, so seek and then confirm with the same undo path.
  function jumpTo(sec, fromTime) {
    const r = state.restore;
    r.phase = 'pending';
    r.tries = 0;
    r.userMoved = false;
    attemptSeek(Math.max(0, Math.round(sec)), fromTime);
  }

  /* ----------------------------------------------------------------- save */

  function saveNow(probe, force) {
    if (!probe || !probe.movieId) return;
    if (probe.movieId !== state.videoId) return;
    const decision = policy.decideSave({
      urlVideoId: state.videoId,
      playerMovieId: probe.movieId,
      currentTime: probe.currentTime,
      force: force,
      now: Date.now(),
      lastSaveAt: state.lastSaveAt
    });
    if (!decision.save) return;
    state.lastSaveAt = Date.now();

    // A light probe carries no metadata, so fall back to the last full probe
    // for this same episode. mergeEntry keeps an old label over a blank one.
    const cached = state.meta.videoId === probe.movieId ? state.meta.metadata : null;
    const meta = probe.metadata || cached || {};

    // A next episode id is only kept when the control that offered it also said
    // which episode it is, and that number is exactly the one after this one.
    // Otherwise it is dropped: a link to the wrong episode is the same failure
    // as resuming in the wrong episode.
    let nextVideoId = null;
    let nextLabel = '';
    const nx = probe.next;
    if (nx && nx.videoId && nx.videoId !== probe.movieId &&
        isNum(meta.season) && isNum(meta.episode)) {
      const m = /S\s*(\d+)\s*[:\s]*E\s*(\d+)/i.exec(nx.label || '');
      if (m && Number(m[1]) === Number(meta.season) && Number(m[2]) === Number(meta.episode) + 1) {
        nextVideoId = nx.videoId;
        nextLabel = String(nx.label || '').replace(/^S\s*\d+\s*[:\s]*E\s*\d+\s*/i, '').trim();
      }
    }

    store.put({
      key: entryKeyFor(probe.movieId),
      service: service ? service.id : 'netflix',
      videoId: probe.movieId,
      time: probe.currentTime,
      duration: probe.duration,
      showTitle: meta.title || '',
      epLabel: meta.epLabel || '',
      season: meta.season,
      episode: meta.episode,
      isEpisode: !!meta.isEpisode,
      nextVideoId: nextVideoId || undefined,
      nextLabel: nextLabel || undefined,
      now: Date.now()
    }, policy.mergeEntry).catch(function () {});
  }

  /* ----------------------------------------------------------------- tick */

  function noteUserMovement(probe) {
    const prev = state.prev;
    if (!prev || prev.movieId !== probe.movieId) return;
    if (state.restore.phase !== 'pending') return;
    // Netflix's own resume also looks like a jump, and it happens in the first
    // seconds of an episode. Only a jump after the grace period is his doing.
    if (Date.now() - state.videoSince < USER_MOVE_GRACE_MS) return;
    if (Date.now() - state.restore.seekAt < 2500) return;
    const delta = Math.abs(probe.currentTime - prev.currentTime);
    if (delta > 4 && !probe.seeking) {
      state.restore.userMoved = true;
      state.restore.phase = 'done';
      writeStatus({ lastRestore: 'user-moved' });
    }
  }

  function tick() {
    if (hrefChanged()) {
      state.videoId = null;
      state.prev = null;
      state.restore = { key: null, phase: 'pending', tries: 0, target: 0, preSeekTime: 0, seekAt: 0, userMoved: false, inFlight: false };
      ui.hideAll();
      titlePageScan(true);
    }

    const urlId = watchId();
    if (!urlId) {
      if (titleId()) titlePageScan(false);
      else if (service && !service.bridge && service.status !== 'unsupported') {
        // A service Athar claims, on a page it cannot name an episode on. It
        // writes nothing here, and the popup says so rather than staying quiet.
        const v = domVideo();
        if (v && v.duration > 0) {
          writeStatus({ mode: 'unidentified', serviceLabel: service.label });
        } else if (state.adapterOk !== false) {
          writeStatus({ mode: 'not-a-watch-page' });
        }
      } else if (state.adapterOk !== false) writeStatus({ mode: 'not-a-watch-page' });
      return;
    }

    const wantFull = Date.now() - state.lastFullProbeAt > FULL_PROBE_EVERY_MS;

    probeOnce(wantFull).then(function (probe) {
      if (!probe) return;
      state.adapterOk = true;
      if (wantFull) state.lastFullProbeAt = Date.now();
      if (probe.metadata && probe.movieId) {
        state.meta = { videoId: probe.movieId, metadata: probe.metadata };
      }

      if (!probe.found) {
        writeStatus({ mode: 'player-not-found', hasPlayer: !!probe.hasPlayer, hasVideo: !!probe.hasVideo });
        return;
      }

      const urlNow = watchId();
      if (!urlNow) return;

      if (probe.movieId !== urlNow) {
        // Mid-handover between episodes. Deliberately do nothing at all.
        writeStatus({ mode: 'handover', urlVideoId: urlNow, movieId: probe.movieId });
        return;
      }

      if (state.videoId !== urlNow) {
        state.videoId = urlNow;
        state.videoSince = Date.now();
        state.prev = null;
        // Ask for the full probe, with the show and episode names, on the next
        // tick rather than up to ten seconds later.
        state.lastFullProbeAt = 0;
        state.meta = { videoId: null, metadata: null };
      }

      noteUserMovement(probe);
      saveNow(probe, false);
      considerRestore(probe);
      state.prev = probe;
      writeStatus({ mode: 'watching', movieId: probe.movieId });
    }).catch(function (err) {
      if (state.adapterOk !== false) {
        state.adapterOk = false;
        writeStatus({ mode: 'adapter-unreachable', error: String(err && err.message) });
      }
    });
  }


  /* ----------------------------------------------------- show page (title) */

  const titleScan = { id: null, count: 0, shown: null };

  function dismissKey(id) { return 'athar.dismissed.' + id; }

  function scheduleTitleScans() {
    [1200, 3500, 8000].forEach(function (ms) { setTimeout(function () { titlePageScan(false); }, ms); });
  }

  // On a show's own page, point at the episode he was last on. An exact match
  // against the episode links on the page wins over a show-name match, because
  // two shows can share a name but not a video id.
  function titlePageScan(force) {
    const tid = titleId();
    if (!tid) return;
    if (titleScan.id !== tid) { titleScan.id = tid; titleScan.count = 0; titleScan.shown = null; }
    if (!force && titleScan.count > 8) return;
    titleScan.count += 1;
    if (sessionStorage.getItem(dismissKey(tid))) return;

    const watchIds = [];
    let links = [];
    try { links = document.querySelectorAll('a[href*="/watch/"]'); } catch (e) { links = []; }
    for (let i = 0; i < links.length; i++) {
      const m = /\/watch\/(\d+)/.exec(links[i].getAttribute('href') || '');
      if (m) watchIds.push(m[1]);
    }

    store.readAll().then(function (doc) {
      const pick = policy.pickForTitlePage(doc.entries, {
        watchIds: watchIds,
        pageTitle: document.title
      });
      if (!pick.entry) return;
      const e = pick.entry;
      if (titleScan.shown === e.videoId) return;
      titleScan.shown = e.videoId;

      const where = policy.describe(e) || 'Episode ' + e.videoId;
      ui.showTitlePill({
        label: where,
        detail: 'You stopped at ' + policy.formatTime(e.time) +
          (e.duration ? ' of ' + policy.formatTime(e.duration) : ''),
        onResume: function () {
          location.href = '/watch/' + e.videoId + '?t=' +
            Math.max(0, Math.floor(e.time - policy.DEFAULTS.rewindSec));
        },
        onDismiss: function () {
          try { sessionStorage.setItem(dismissKey(tid), '1'); } catch (err) {}
          ui.hideAll();
        }
      });
    }).catch(function () {});
  }

  /* --------------------------------------------------------------- forces */

  function forceSave() {
    if (!state.videoId) return;
    probeOnce(true).then(function (probe) {
      if (probe && probe.found && probe.movieId === state.videoId) saveNow(probe, true);
    }).catch(function () {});
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') forceSave();
  });
  window.addEventListener('pagehide', forceSave);

  /* ------------------------------------------------------------------ run */

  setInterval(tick, TICK_MS);
  tick();
  scheduleTitleScans();

  // Exposed for the test harness only. It is inert on Netflix.
  window.__atharTestHooks = {
    tick: tick,
    state: state,
    saveNow: saveNow,
    considerRestore: considerRestore,
    titlePageScan: titlePageScan,
    watchId: watchId,
    titleId: titleId
  };
})();
