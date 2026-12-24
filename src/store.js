/*
 * Athar - the saved positions, in this browser only.
 *
 * One chrome.storage.local key holds every position. Nothing here talks to a
 * network, an account or a server; the data never leaves the profile.
 * Writes are serialised through a promise chain so two ticks cannot clobber
 * each other with a read-modify-write race.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else { root.Athar = root.Athar || {}; root.Athar.store = mod; }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const KEY = 'athar.positions.v1';
  const STATUS_KEY = 'athar.status.v1';
  const VERSION = 1;

  function chromeBackend() {
    const c = typeof chrome !== 'undefined' ? chrome : null;
    if (!c || !c.storage || !c.storage.local) return null;
    return {
      get: function (k) {
        return new Promise(function (resolve) {
          try {
            const r = c.storage.local.get(k, function (v) { resolve(v || {}); });
            if (r && typeof r.then === 'function') r.then(function (v) { resolve(v || {}); }, function () { resolve({}); });
          } catch (e) { resolve({}); }
        });
      },
      set: function (obj) {
        return new Promise(function (resolve) {
          try {
            const r = c.storage.local.set(obj, function () { resolve(); });
            if (r && typeof r.then === 'function') r.then(resolve, resolve);
          } catch (e) { resolve(); }
        });
      },
      remove: function (k) {
        return new Promise(function (resolve) {
          try {
            const r = c.storage.local.remove(k, function () { resolve(); });
            if (r && typeof r.then === 'function') r.then(resolve, resolve);
          } catch (e) { resolve(); }
        });
      }
    };
  }

  function memoryBackend(seed) {
    const data = Object.assign({}, seed || {});
    return {
      get: function (k) {
        const out = {};
        const keys = Array.isArray(k) ? k : [k];
        keys.forEach(function (key) { if (key in data) out[key] = data[key]; });
        return Promise.resolve(JSON.parse(JSON.stringify(out)));
      },
      set: function (obj) {
        Object.keys(obj).forEach(function (k) { data[k] = JSON.parse(JSON.stringify(obj[k])); });
        return Promise.resolve();
      },
      remove: function (k) {
        (Array.isArray(k) ? k : [k]).forEach(function (key) { delete data[key]; });
        return Promise.resolve();
      },
      _dump: function () { return data; }
    };
  }

  function create(opts) {
    const o = opts || {};
    const backend = o.backend || chromeBackend() || memoryBackend();
    const prune = o.prune || function (e) { return e; };
    const normalize = o.normalize || function (e) { return e; };
    let chain = Promise.resolve();

    function serial(fn) {
      const next = chain.then(fn, fn);
      chain = next.catch(function () {});
      return next;
    }

    function readAll() {
      return backend.get(KEY).then(function (raw) {
        const doc = raw && raw[KEY];
        if (!doc || typeof doc !== 'object' || doc.version !== VERSION) {
          return { version: VERSION, entries: {} };
        }
        return { version: VERSION, entries: normalize(doc.entries || {}) };
      });
    }

    function writeAll(doc) {
      const payload = {};
      payload[KEY] = { version: VERSION, entries: prune(doc.entries || {}) };
      return backend.set(payload).then(function () { return payload[KEY]; });
    }

    return {
      readAll: function () { return serial(readAll); },

      // `key` is a service-qualified key, from policy.entryKey.
      get: function (key) {
        return readAll().then(function (doc) { return doc.entries[String(key)] || null; });
      },

      // Merge one observation in. Returns the stored entry.
      put: function (observed, merge) {
        return serial(function () {
          return readAll().then(function (doc) {
            const id = String(observed.key);
            const entry = merge(doc.entries[id] || null, observed);
            doc.entries[id] = entry;
            return writeAll(doc).then(function () { return entry; });
          });
        });
      },

      remove: function (key) {
        return serial(function () {
          return readAll().then(function (doc) {
            delete doc.entries[String(key)];
            return writeAll(doc);
          });
        });
      },

      clear: function () {
        return serial(function () {
          return writeAll({ version: VERSION, entries: {} });
        });
      },

      setStatus: function (status) {
        const payload = {};
        payload[STATUS_KEY] = status;
        return backend.set(payload);
      },

      getStatus: function () {
        return backend.get(STATUS_KEY).then(function (raw) {
          return (raw && raw[STATUS_KEY]) || null;
        });
      },

      _backend: backend
    };
  }

  return { create: create, KEY: KEY, STATUS_KEY: STATUS_KEY, VERSION: VERSION, memoryBackend: memoryBackend };
});
