/* scheduler.js - what she sees next, and what she is quietly still working on.
 *
 * There are 120 things to learn: 30 objects x 4 languages. Each one carries a
 * strength between 0 and 1 and a time it is next due. Words she gets come back
 * later and later; words she misses come back within a few pictures, without
 * any fuss being made about it.
 *
 * New objects are let in a few at a time so the pool never feels like a wall.
 */
(function (root) {
  'use strict';

  var VERSION = 1;
  var MIN_POOL = 6;
  var GROW_AT = 0.62;          /* average strength before a new object joins */
  var RECENT_MEMORY = 8;       /* how many recent cards to avoid repeating */

  /* how long until a card is due again, by streak, in minutes */
  var INTERVALS = [0.5, 2, 6, 20, 60, 240, 1440, 4320];

  var Words = null;
  var state = null;
  var recent = [];
  var lastLang = null;
  var dirty = false;

  function W() { if (!Words) Words = root.Alina.Words; return Words; }

  function blank() {
    return { v: VERSION, cards: {}, counter: 0, pool: MIN_POOL, updatedAt: Date.now() };
  }

  function card(key) {
    if (!state.cards[key]) {
      state.cards[key] = {
        seen: 0, got: 0, missed: 0, streak: 0,
        strength: 0, lastAt: 0, dueAt: 0, repeatAt: 0
      };
    }
    return state.cards[key];
  }

  function init(saved) {
    if (saved && saved.v === VERSION && saved.cards) {
      state = saved;
      if (!state.pool || state.pool < MIN_POOL) state.pool = MIN_POOL;
    } else {
      state = blank();
    }
    recent = [];
    lastLang = null;
    return state;
  }

  /* Objects are introduced in order, so the first sessions stay small. */
  function activeItems() {
    var items = W().items;
    var n = Math.min(items.length, Math.max(MIN_POOL, state.pool));
    return items.slice(0, n);
  }

  function maybeGrow() {
    var items = activeItems();
    if (items.length >= W().items.length) return;
    var langs = W().LANGS;
    var total = 0, n = 0;
    for (var i = 0; i < items.length; i++) {
      for (var l = 0; l < langs.length; l++) {
        var c = state.cards[W().key(items[i].id, langs[l].id)];
        total += c ? c.strength : 0;
        n++;
      }
    }
    if (n && (total / n) >= GROW_AT) state.pool = items.length + 1;
  }

  function isRecent(key) {
    for (var i = 0; i < recent.length; i++) if (recent[i] === key) return true;
    return false;
  }

  function lastItemId() {
    if (!recent.length) return null;
    return W().parseKey(recent[recent.length - 1]).itemId;
  }

  /* Pick the next (object, language). Higher score wins; a little randomness
   * keeps consecutive sessions from feeling identical. */
  /* `allow(itemId, langId)` lets the app rule out anything it cannot say out
   * loud right now - a language with no voice installed and no recordings. */
  function next(allow) {
    var items = activeItems();
    var langs = W().LANGS;
    var now = Date.now();
    var prevItem = lastItemId();
    var best = null, bestScore = -1e9;

    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      for (var l = 0; l < langs.length; l++) {
        var langId = langs[l].id;
        if (allow && !allow(item.id, langId)) continue;
        var key = W().key(item.id, langId);
        var c = state.cards[key];
        var score = 0;

        if (!c) {
          score += 30;                                  /* never met - worth meeting */
        } else {
          if (c.repeatAt && state.counter >= c.repeatAt) score += 120;  /* quietly due again */
          else if (c.repeatAt) score -= 40;             /* missed just now, give it room */
          if (c.dueAt && now >= c.dueAt) score += 25 + Math.min(30, (now - c.dueAt) / 60000);
          else if (c.dueAt) score -= 30;
          score += (1 - c.strength) * 25;
          if (c.lastAt) score -= Math.max(0, 20 - (now - c.lastAt) / 30000);
        }

        if (item.id === prevItem) score -= 60;          /* not the same picture twice */
        if (isRecent(key)) score -= 70;
        if (langId === lastLang) score -= 22;           /* rotate through the four */
        score += Math.random() * 12;

        if (score > bestScore) { bestScore = score; best = { item: item, langId: langId, key: key }; }
      }
    }

    if (!best) return null;
    var existing = state.cards[best.key];
    best.isRepeat = !!(existing && existing.repeatAt && state.counter >= existing.repeatAt);
    best.first = !existing;
    return best;
  }

  /* Record how the answer went and decide when the word comes back. */
  function record(key, correct, confidence) {
    var c = card(key);
    var now = Date.now();
    c.seen++;
    c.lastAt = now;
    state.counter++;

    if (correct) {
      c.got++;
      c.streak = Math.min(INTERVALS.length - 1, c.streak + 1);
      c.strength = c.strength + (1 - c.strength) * (0.35 + 0.25 * Math.min(1, confidence || 0.5));
      c.repeatAt = 0;
      c.dueAt = now + INTERVALS[c.streak] * 60000;
    } else {
      c.missed++;
      c.streak = 0;
      c.strength = c.strength * 0.55;
      /* back in three to five pictures - no announcement, it just returns */
      c.repeatAt = state.counter + 3 + Math.floor(Math.random() * 3);
      c.dueAt = now + INTERVALS[0] * 60000;
    }

    recent.push(key);
    while (recent.length > RECENT_MEMORY) recent.shift();
    lastLang = W().parseKey(key).langId;

    maybeGrow();
    state.updatedAt = now;
    dirty = true;
    return c;
  }

  /* Nothing was said at all: not a miss, just try that one again soon. */
  function skipped(key) {
    var c = card(key);
    c.lastAt = Date.now();
    state.counter++;
    c.repeatAt = state.counter + 4 + Math.floor(Math.random() * 3);
    recent.push(key);
    while (recent.length > RECENT_MEMORY) recent.shift();
    lastLang = W().parseKey(key).langId;
    dirty = true;
  }

  function getState() { return state; }
  function isDirty() { return dirty; }
  function clean() { dirty = false; }
  function reset() { state = blank(); recent = []; lastLang = null; dirty = true; return state; }

  /* Summary for the grown-ups' panel - never shown to her. */
  function summary() {
    var langs = W().LANGS;
    var items = W().items;
    var byLang = {};
    for (var l = 0; l < langs.length; l++) {
      byLang[langs[l].id] = { seen: 0, learning: 0, solid: 0, missed: 0, attempts: 0, got: 0 };
    }
    var weakest = [];
    for (var i = 0; i < items.length; i++) {
      for (l = 0; l < langs.length; l++) {
        var key = W().key(items[i].id, langs[l].id);
        var c = state.cards[key];
        if (!c || !c.seen) continue;
        var b = byLang[langs[l].id];
        b.seen++;
        b.attempts += c.seen;
        b.got += c.got;
        if (c.strength >= 0.7) b.solid++; else b.learning++;
        if (c.missed) b.missed += c.missed;
        weakest.push({ key: key, itemId: items[i].id, langId: langs[l].id, strength: c.strength, seen: c.seen, got: c.got });
      }
    }
    weakest.sort(function (a, b2) { return a.strength - b2.strength; });
    return {
      counter: state.counter,
      poolSize: Math.min(items.length, state.pool),
      totalCards: items.length * langs.length,
      byLang: byLang,
      weakest: weakest.slice(0, 12)
    };
  }

  root.Alina = root.Alina || {};
  root.Alina.Scheduler = {
    init: init,
    next: next,
    record: record,
    skipped: skipped,
    reset: reset,
    state: getState,
    isDirty: isDirty,
    clean: clean,
    summary: summary,
    activeItems: activeItems
  };
})(this);
