/*
 * Athar - the only thing he sees on the page.
 *
 * One shadow-root host, so Netflix's stylesheet cannot reach it and ours cannot
 * leak out. It stays out of the way: nothing appears until Athar has actually
 * done something, and every message can be dismissed.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else { root.Athar = root.Athar || {}; root.Athar.ui = mod; }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const HOST_ID = 'athar-ui-host';
  const CSS = [
    ':host{all:initial}',
    '.wrap{position:fixed;left:20px;bottom:20px;z-index:2147483646;display:flex;flex-direction:column;gap:8px;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;',
    'font-size:13px;line-height:1.35;pointer-events:none;}',
    '.card{pointer-events:auto;background:rgba(18,18,18,.94);color:#f2f2f2;border:1px solid rgba(255,255,255,.14);',
    'border-radius:10px;padding:10px 12px;max-width:340px;box-shadow:0 6px 24px rgba(0,0,0,.45);',
    'display:flex;flex-direction:column;gap:8px;}',
    '.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
    '.mark{font-weight:700;letter-spacing:.02em;color:#e50914;}',
    '.txt{color:#e8e8e8;}',
    '.muted{color:#a3a3a3;font-size:12px;}',
    'button{all:unset;cursor:pointer;font:inherit;padding:4px 9px;border-radius:6px;',
    'border:1px solid rgba(255,255,255,.2);color:#f2f2f2;background:rgba(255,255,255,.06);}',
    'button:hover{background:rgba(255,255,255,.14);}',
    'button.primary{border-color:rgba(229,9,20,.8);background:rgba(229,9,20,.22);}',
    'button.x{border:0;background:none;color:#8f8f8f;padding:0 2px;margin-left:auto;font-size:15px;line-height:1;}'
  ].join('');

  let host = null, shadow = null, wrap = null, hideTimer = null, card = null;

  function ensure() {
    if (host && host.isConnected) return true;
    if (!document.body) return false;
    host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      document.body.appendChild(host);
    }
    shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    shadow.textContent = '';
    const style = document.createElement('style');
    style.textContent = CSS;
    wrap = document.createElement('div');
    wrap.className = 'wrap';
    shadow.appendChild(style);
    shadow.appendChild(wrap);
    return true;
  }

  function clearTimer() {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
  }

  function clear() {
    clearTimer();
    card = null;
    if (wrap) wrap.textContent = '';
  }

  function mount(build, autoHideMs) {
    if (!ensure()) return;
    clear();
    card = build();
    if (!card) return;
    wrap.appendChild(card);
    if (autoHideMs) hideTimer = setTimeout(clear, autoHideMs);
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function button(label, cls, onClick) {
    const b = el('button', cls, label);
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      try { onClick(); } finally { clear(); }
    });
    return b;
  }

  // Shown after Athar has moved the player: what it did, and the two ways out.
  function showResumed(opts) {
    mount(function () {
      const c = el('div', 'card');
      const row = el('div', 'row');
      row.appendChild(el('span', 'mark', 'Athar'));
      row.appendChild(el('span', 'txt', 'Resumed at ' + opts.timeText));
      row.appendChild(button('\u00d7', 'x', function () {}));
      c.appendChild(row);

      const actions = el('div', 'row');
      actions.appendChild(button('Undo', '', opts.onUndo));
      actions.appendChild(button('Start over', '', opts.onStartOver));
      c.appendChild(actions);
      c.appendChild(el('div', 'muted', 'Athar remembers this episode in this browser only.'));
      return c;
    }, 12000);
  }

  // Not confident enough to move him without asking.
  function offerResume(opts) {
    mount(function () {
      const c = el('div', 'card');
      const row = el('div', 'row');
      row.appendChild(el('span', 'mark', 'Athar'));
      row.appendChild(el('span', 'txt', 'You stopped at ' + opts.timeText));
      row.appendChild(button('\u00d7', 'x', function () {}));
      c.appendChild(row);
      const actions = el('div', 'row');
      actions.appendChild(button('Resume from there', 'primary', opts.onAccept));
      c.appendChild(actions);
      return c;
    }, 15000);
  }

  // A position from a different service. Always a question, never a jump: the
  // match across services is a guess about which show and which episode this
  // is, so it says where the position came from and waits to be tapped.
  function offerCrossService(opts) {
    mount(function () {
      const c = el('div', 'card');
      const row = el('div', 'row');
      row.appendChild(el('span', 'mark', 'Athar'));
      row.appendChild(el('span', 'txt', 'You were at ' + opts.timeText + ' on ' + opts.sourceLabel));
      row.appendChild(button('\u00d7', 'x', function () {}));
      c.appendChild(row);
      c.appendChild(el('div', 'muted', opts.label));
      const actions = el('div', 'row');
      actions.appendChild(button('Continue here from there', 'primary', opts.onAccept));
      c.appendChild(actions);
      return c;
    }, 20000);
  }

  // On a show's own page: which episode he was on.
  function showTitlePill(opts) {
    mount(function () {
      const c = el('div', 'card');
      const row = el('div', 'row');
      row.appendChild(el('span', 'mark', 'Athar'));
      row.appendChild(el('span', 'txt', opts.label));
      row.appendChild(button('\u00d7', 'x', opts.onDismiss || function () {}));
      c.appendChild(row);
      if (opts.detail) c.appendChild(el('div', 'muted', opts.detail));
      const actions = el('div', 'row');
      actions.appendChild(button('Carry on', 'primary', opts.onResume));
      c.appendChild(actions);
      return c;
    }, 0);
  }

  function showNote(text) {
    mount(function () {
      const c = el('div', 'card');
      const row = el('div', 'row');
      row.appendChild(el('span', 'mark', 'Athar'));
      row.appendChild(el('span', 'txt', text));
      c.appendChild(row);
      return c;
    }, 5000);
  }

  function hideAll() { clear(); }

  return {
    showResumed: showResumed,
    offerResume: offerResume,
    offerCrossService: offerCrossService,
    showTitlePill: showTitlePill,
    showNote: showNote,
    hideAll: hideAll,
    HOST_ID: HOST_ID
  };
});
