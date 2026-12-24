/*
 * Athar - the popup.
 *
 * Two jobs. First, say whether Athar can see the player right now: that line is
 * what turns "it stopped working" into "Athar needs an update". Second, show
 * every place it remembers as a card per episode, with every service's position
 * for that episode inside the card, because the same show on two services is the
 * one thing this can show that nothing else does.
 *
 * No network, no images fetched: the promise is that nothing leaves the browser,
 * and a poster would cost exactly that.
 */
(function () {
  'use strict';

  const policy = window.Athar.policy;
  const services = window.Athar.services;
  const store = window.Athar.store.create({
    prune: function (entries) { return policy.prune(entries, Date.now()); },
    normalize: function (entries) { return policy.migrateEntries(entries); }
  });

  const $ = function (id) { return document.getElementById(id); };
  let filter = 'all';
  let entries = {};

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  /* ------------------------------------------------------------- status */

  function setState(kind, text, hint, meta) {
    $('dot').className = 'dot ' + kind;
    $('state').textContent = text;
    $('stateHint').textContent = hint || '';
    $('stateMeta').textContent = meta || '';
  }

  function showStatus(status, tabUrl) {
    const d = policy.describeStatus(status, tabUrl, Date.now());
    const meta = [];
    if (status && status.service) meta.push(services.labelOf(status.service));
    if (status && status.videoId) meta.push('episode ' + status.videoId);
    if (status && status.restorePhase && status.restorePhase !== 'pending') {
      meta.push('restore ' + status.restorePhase);
    }
    setState(d.kind, d.text, d.hint, meta.join(' \u00b7 '));
  }

  /* --------------------------------------------------------------- card */

  function watchUrl(entry) {
    if (entry.service === 'prime') {
      return 'https://www.primevideo.com/detail/' + entry.videoId;
    }
    // t= is an undocumented Netflix feature: harmless if Netflix drops it,
    // because Athar restores the same position once the page is playing.
    return 'https://www.netflix.com/watch/' + entry.videoId +
      '?t=' + Math.max(0, Math.floor(entry.time - policy.DEFAULTS.rewindSec));
  }

  function card(group) {
    const c = el('div', 'card');

    const top = el('div', 'top');
    top.appendChild(el('div', 'show', group.showTitle || 'Untitled'));
    if (group.isEpisode && group.season != null && group.episode != null) {
      top.appendChild(el('div', 'badge', 'S' + group.season + ' E' + group.episode));
    }
    c.appendChild(top);

    const epName = group.epLabel ? group.epLabel.replace(/^S\d+:\s*E\d+\s*/, '').trim() : '';
    if (epName) c.appendChild(el('div', 'ep', epName));

    const track = el('div', 'track');
    const fill = el('div', 'fill');
    fill.style.width = Math.round((group.progress || 0) * 100) + '%';
    track.appendChild(fill);
    c.appendChild(track);

    const svcs = el('div', 'svcs');
    group.services.forEach(function (s) {
      const chip = el('span', 'svc ' + s.service);
      chip.appendChild(el('i'));
      chip.appendChild(el('b', null, services.labelOf(s.service)));
      const where = policy.formatTime(s.time) +
        (s.duration ? ' / ' + policy.formatTime(s.duration) : '');
      chip.appendChild(el('span', null, where + (s.finished ? ' \u00b7 finished' : '')));
      svcs.appendChild(chip);
    });
    c.appendChild(svcs);

    const actions = el('div', 'actions');
    if (!group.lead.finished) {
      const a = el('a', null, group.serviceCount > 1 ? 'Carry on \u00b7 ' + services.labelOf(group.lead.service) : 'Carry on');
      a.href = watchUrl(group.lead);
      a.target = '_blank';
      a.rel = 'noreferrer';
      actions.appendChild(a);
    }
    actions.appendChild(el('div', 'spacer'));
    const forget = el('button', null, group.serviceCount > 1 ? 'Forget both' : 'Forget');
    forget.addEventListener('click', function () {
      Promise.all(group.services.map(function (s) { return store.remove(s.key); })).then(load);
    });
    actions.appendChild(forget);
    c.appendChild(actions);

    return c;
  }

  /* --------------------------------------------------------------- list */

  function render() {
    const groups = policy.groupForPopup(entries).filter(function (g) {
      if (filter === 'series') return g.isEpisode;
      if (filter === 'films') return !g.isEpisode;
      return true;
    });

    const list = $('list');
    list.textContent = '';
    if (!groups.length) {
      const p = el('div', 'empty',
        Object.keys(entries).length
          ? 'Nothing under this filter.'
          : 'Nothing saved yet. Play something on Netflix or Prime Video and Athar will remember where you are.');
      list.appendChild(p);
    } else {
      groups.forEach(function (g) { list.appendChild(card(g)); });
    }

    const stats = policy.statsFor(entries);
    $('statShows').textContent = stats.shows;
    $('statEpisodes').textContent = stats.episodes;
    $('statFinished').textContent = stats.finished;

    const n = Object.keys(entries).length;
    $('count').textContent = n + (n === 1 ? ' place' : ' places') +
      (groups.length !== n ? ' \u00b7 ' + groups.length + ' cards' : '');
  }

  function load() {
    return store.readAll().then(function (doc) {
      entries = doc.entries || {};
      render();
    });
  }

  function setFilter(next) {
    filter = next;
    $('fAll').setAttribute('aria-pressed', String(next === 'all'));
    $('fSeries').setAttribute('aria-pressed', String(next === 'series'));
    $('fFilms').setAttribute('aria-pressed', String(next === 'films'));
    render();
  }

  function init() {
    $('version').textContent = 'v' + chrome.runtime.getManifest().version;

    $('fAll').addEventListener('click', function () { setFilter('all'); });
    $('fSeries').addEventListener('click', function () { setFilter('series'); });
    $('fFilms').addEventListener('click', function () { setFilter('films'); });

    $('clear').addEventListener('click', function () {
      if (!window.confirm('Forget every saved position? This cannot be undone.')) return;
      store.clear().then(load);
    });

    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      const tab = tabs && tabs[0];
      store.getStatus().then(function (status) {
        showStatus(status, tab && tab.url);
      });
    });

    load();
  }

  init();
})();
