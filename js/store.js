/* store.js - everything the app remembers, kept on the device.
 * Two IndexedDB stores:
 *   clips    key "<itemId>:<langId>:<voice>"  -> { blob, mime, sampleRate, createdAt }
 *   kv       key string                        -> arbitrary JSON (progress, settings)
 * Progress falls back to localStorage if IndexedDB is unavailable or blocked,
 * so a locked-down iPad still keeps track of which words she missed.
 */
(function (root) {
  'use strict';

  var DB_NAME = 'alina';
  var DB_VERSION = 1;
  var dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!root.indexedDB) { reject(new Error('no indexeddb')); return; }
      var req = root.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('clips')) db.createObjectStore('clips');
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('idb open failed')); };
    });
    dbPromise['catch'](function () { /* handled by callers */ });
    return dbPromise;
  }

  function tx(storeName, mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(storeName, mode);
        var store = t.objectStore(storeName);
        var req = fn(store);
        t.onabort = function () { reject(t.error || new Error('aborted')); };
        t.onerror = function () { reject(t.error || new Error('tx error')); };
        t.oncomplete = function () { resolve(req ? req.result : undefined); };
      });
    });
  }

  /* ---- clips (parent voice recordings) ---------------------------------- */

  function clipKey(itemId, langId, voice) { return itemId + ':' + langId + ':' + (voice || 'a'); }

  function putClip(itemId, langId, voice, blob, sampleRate) {
    return tx('clips', 'readwrite', function (s) {
      return s.put({
        blob: blob,
        mime: blob.type || 'audio/wav',
        sampleRate: sampleRate || 0,
        createdAt: Date.now()
      }, clipKey(itemId, langId, voice));
    });
  }

  function getClip(itemId, langId, voice) {
    return tx('clips', 'readonly', function (s) {
      return s.get(clipKey(itemId, langId, voice));
    });
  }

  function deleteClip(itemId, langId, voice) {
    return tx('clips', 'readwrite', function (s) {
      return s['delete'](clipKey(itemId, langId, voice));
    });
  }

  /* Which (item, lang, voice) combinations have a recording?
   * Returned as a plain map so the rest of the app can check synchronously. */
  function listClipKeys() {
    return tx('clips', 'readonly', function (s) {
      return s.getAllKeys ? s.getAllKeys() : null;
    }).then(function (keys) {
      var map = {};
      if (!keys) return map;
      for (var i = 0; i < keys.length; i++) map[keys[i]] = true;
      return map;
    })['catch'](function () { return {}; });
  }

  /* ---- key/value (progress + settings) ---------------------------------- */

  function lsKey(key) { return 'alina:' + key; }

  function getKV(key, fallback) {
    return tx('kv', 'readonly', function (s) { return s.get(key); })
      .then(function (v) {
        if (v === undefined || v === null) return readLocal(key, fallback);
        return v;
      })['catch'](function () { return readLocal(key, fallback); });
  }

  function setKV(key, value) {
    writeLocal(key, value);
    return tx('kv', 'readwrite', function (s) { return s.put(value, key); })
      ['catch'](function () { /* localStorage copy already written */ });
  }

  function readLocal(key, fallback) {
    try {
      var raw = root.localStorage.getItem(lsKey(key));
      if (raw === null) return fallback;
      return JSON.parse(raw);
    } catch (e) { return fallback; }
  }

  function writeLocal(key, value) {
    try { root.localStorage.setItem(lsKey(key), JSON.stringify(value)); } catch (e) { /* quota / private mode */ }
  }

  function clearProgress() {
    try { root.localStorage.removeItem(lsKey('progress')); } catch (e) { /* ignore */ }
    return tx('kv', 'readwrite', function (s) { return s['delete']('progress'); })
      ['catch'](function () { /* ignore */ });
  }

  /* Rough estimate of stored audio, shown in the grown-ups' panel. */
  function usage() {
    if (root.navigator && root.navigator.storage && root.navigator.storage.estimate) {
      return root.navigator.storage.estimate()['catch'](function () { return null; });
    }
    return Promise.resolve(null);
  }

  root.Alina = root.Alina || {};
  root.Alina.Store = {
    clipKey: clipKey,
    putClip: putClip,
    getClip: getClip,
    deleteClip: deleteClip,
    listClipKeys: listClipKeys,
    getKV: getKV,
    setKV: setKV,
    clearProgress: clearProgress,
    usage: usage
  };
})(this);
