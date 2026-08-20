/* app.js - the loop she actually plays.
 *
 *   picture  ->  tap  ->  hear the word  ->  say it back  ->  a sound that
 *   means yes, or the word again, quietly  ->  next picture
 *
 * No text, no menu, no score. The only control is the picture itself.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  var A, Mic, Words, Store, Scoring, Scheduler;

  var el = {};
  var settings = {
    sensitivity: 'normal',
    langs: { en: true, es: true, zh: true, ja: true },
    listenMs: 4000,
    waitMs: 2800
  };

  var clipIndex = {};        /* "item:lang:voice" -> true */
  var featureCache = {};     /* "item:lang:voice" -> analysed reference */
  var current = null;        /* { item, langId, key } */
  var busy = false;
  var booted = false;
  var idleTimer = null;
  var saveTimer = null;
  var sayableLangs = {};

  /* ---- boot ---------------------------------------------------------------- */

  function boot() {
    A = root.Alina.Audio;
    Mic = root.Alina.Mic;
    Words = root.Alina.Words;
    Store = root.Alina.Store;
    Scoring = root.Alina.Scoring;
    Scheduler = root.Alina.Scheduler;

    el.body = doc.body;
    el.stage = doc.getElementById('stage');
    el.card = doc.getElementById('card');
    el.pic = doc.getElementById('pic');
    el.sparkles = doc.getElementById('sparkles');
    el.gate = doc.getElementById('gate');

    Promise.all([
      Store.getKV('progress', null),
      Store.getKV('settings', null),
      Store.listClipKeys()
    ]).then(function (res) {
      Scheduler.init(res[0]);
      applySettings(res[1]);
      clipIndex = res[2] || {};
      refreshSayable();
      booted = true;
      setState('idle');
      showNext(true);
      root.Alina.Parent.attach({
        gate: el.gate,
        onClose: onPanelClosed,
        settings: settings,
        saveSettings: saveSettings,
        reloadClips: reloadClips
      });
      registerServiceWorker();
    });

    /* Any tap anywhere starts the round for the picture on screen. */
    bindTap(el.stage, onTap);

    /* iOS reports its installed voices a moment after load, so what the iPad
     * can actually say is not known at boot. */
    if (root.speechSynthesis && root.speechSynthesis.addEventListener) {
      root.speechSynthesis.addEventListener('voiceschanged', function () {
        if (booted) refreshSayable();
      });
    }

    doc.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    doc.addEventListener('gesturestart', function (e) { e.preventDefault(); });
    doc.addEventListener('visibilitychange', function () {
      if (doc.hidden) { A.stopEverything(); flush(); }
    });
    root.addEventListener('pagehide', flush, false);
  }

  function applySettings(saved) {
    if (!saved) return;
    if (saved.sensitivity) settings.sensitivity = saved.sensitivity;
    if (saved.langs) settings.langs = saved.langs;
    if (saved.listenMs) settings.listenMs = saved.listenMs;
  }

  function saveSettings() {
    Store.setKV('settings', settings);
    refreshSayable();
  }

  function reloadClips() {
    return Store.listClipKeys().then(function (map) {
      clipIndex = map || {};
      featureCache = {};
      refreshSayable();
      return clipIndex;
    });
  }

  /* A language is usable if the iPad can speak it or we have recordings in
   * it. Anything else is left out of the rotation rather than mispronounced. */
  function refreshSayable() {
    A.loadVoices();
    sayableLangs = {};
    var langs = Words.LANGS;
    for (var i = 0; i < langs.length; i++) {
      var id = langs[i].id;
      if (settings.langs[id] === false) continue;
      sayableLangs[id] = A.hasVoice(langs[i].bcp47) || hasAnyClip(id);
    }
  }

  function hasAnyClip(langId) {
    for (var key in clipIndex) {
      if (clipIndex.hasOwnProperty(key) && key.split(':')[1] === langId) return true;
    }
    return false;
  }

  function allowCard(itemId, langId) {
    if (settings.langs[langId] === false) return false;
    if (sayableLangs[langId]) return true;
    return voicesForCard(itemId, langId).length > 0;
  }

  function voicesForCard(itemId, langId) {
    var out = [];
    if (clipIndex[itemId + ':' + langId + ':a']) out.push('a');
    if (clipIndex[itemId + ':' + langId + ':b']) out.push('b');
    return out;
  }

  /* ---- showing a picture ---------------------------------------------------- */

  function showNext(first) {
    var pick = Scheduler.next(allowCard);
    if (!pick) {
      /* nothing can be said out loud: fall back to whatever has a voice */
      pick = Scheduler.next(null);
      if (!pick) return;
    }
    current = pick;
    var item = pick.item;

    if (!first) el.stage.classList.add('leaving');
    root.setTimeout(function () {
      doc.documentElement.style.setProperty('--hue', String(item.hue));
      el.pic.textContent = item.emoji;
      el.stage.classList.remove('leaving');
      el.stage.classList.add('arriving');
      root.setTimeout(function () { el.stage.classList.remove('arriving'); }, 640);
      setState('idle');
      armIdleNudge();
      warmReferences(pick);
    }, first ? 0 : 340);
  }

  function armIdleNudge() {
    if (idleTimer) root.clearTimeout(idleTimer);
    idleTimer = root.setTimeout(function () {
      if (busy) return;
      el.body.classList.add('nudge');
      root.setTimeout(function () { el.body.classList.remove('nudge'); }, 1700);
      armIdleNudge();
    }, 22000);
  }

  /* ---- one round ------------------------------------------------------------ */

  function onTap() {
    if (!booted || busy) return;
    A.unlock();
    if (idleTimer) root.clearTimeout(idleTimer);
    /* asking for the microphone has to happen inside the tap on iOS */
    Mic.open().then(function () { runRound(); });
  }

  function runRound() {
    if (busy || !current) return;
    busy = true;
    var card = current;

    setState('say');
    sayWord(card, 1).then(function () {
      return pause(220);
    }).then(function () {
      if (Mic.isOpen()) {
        setState('listen');
        A.tick();
        return Mic.listen({
          maxMs: settings.listenMs,
          waitMs: settings.waitMs,
          silenceMs: 700,
          onLevel: onLevel
        });
      }
      /* no microphone: leave her a turn anyway, then say it again with her */
      setState('listen');
      return pause(2400).then(function () { return { samples: null, spoke: false, reason: 'no-mic' }; });
    }).then(function (heard) {
      setLevel(0);
      setState('think');
      return verdictFor(card, heard);
    }).then(function (verdict) {
      return respond(card, verdict);
    }).then(function () {
      busy = false;
      showNext(false);
      saveSoon();
    })['catch'](function () {
      busy = false;
      setState('idle');
      showNext(false);
    });
  }

  function onLevel(rms, thresh) {
    var v = rms / Math.max(0.02, thresh * 4);
    setLevel(v > 1 ? 1 : v);
  }

  function setLevel(v) {
    doc.documentElement.style.setProperty('--level', v.toFixed(3));
  }

  /* ---- saying the word ------------------------------------------------------ */

  function sayWord(card, gain) {
    var voices = voicesForCard(card.item.id, card.langId);
    if (voices.length) {
      var voice = voices[Math.floor(Math.random() * voices.length)];
      return playClip(card.item.id, card.langId, voice, gain)['catch'](function () {
        return speakWord(card, gain);
      });
    }
    return speakWord(card, gain);
  }

  function speakWord(card, gain) {
    var lang = Words.lang(card.langId);
    var word = card.item.words[card.langId];
    return A.speak(word.text, lang.bcp47, {
      rate: 0.72,
      volume: gain === undefined ? 1 : gain
    });
  }

  function playClip(itemId, langId, voice, gain) {
    return Store.getClip(itemId, langId, voice).then(function (rec) {
      if (!rec || !rec.blob) throw new Error('missing clip');
      return A.bufferFor(itemId, langId, voice, rec.blob);
    }).then(function (buf) {
      return A.playBuffer(buf, gain === undefined ? 1 : gain);
    });
  }

  /* ---- did she get it? ------------------------------------------------------- */

  function verdictFor(card, heard) {
    if (!heard || !heard.samples || !heard.spoke) {
      return Promise.resolve({ spoke: false, correct: false, confidence: 0, reason: 'quiet' });
    }
    var attempt = Scoring.analyse(heard.samples, heard.sampleRate);
    if (!attempt) {
      return Promise.resolve({ spoke: false, correct: false, confidence: 0, reason: 'quiet' });
    }
    return referenceFor(card).then(function (ref) {
      return cohortFor(card).then(function (cohort) {
        return Scoring.judge(attempt, ref, cohort, card.item.words[card.langId], {
          sensitivity: settings.sensitivity
        });
      });
    });
  }

  /* The grown-up's recording of this exact word, analysed once and kept. */
  function referenceFor(card) {
    var voices = voicesForCard(card.item.id, card.langId);
    if (!voices.length) return Promise.resolve(null);
    return analysedClip(card.item.id, card.langId, voices[0]);
  }

  function analysedClip(itemId, langId, voice) {
    var key = itemId + ':' + langId + ':' + voice;
    if (featureCache[key] !== undefined) return Promise.resolve(featureCache[key]);
    return Store.getClip(itemId, langId, voice).then(function (rec) {
      if (!rec || !rec.blob) { featureCache[key] = null; return null; }
      return A.blobToSamples(rec.blob).then(function (audio) {
        var f = Scoring.analyse(audio.samples, audio.sampleRate);
        featureCache[key] = f;
        return f;
      });
    })['catch'](function () { featureCache[key] = null; return null; });
  }

  /* Recordings of *other* words in the same language. Comparing against these
   * as well is what turns a vague similarity into a decision: the right word
   * has to beat the wrong ones, not just clear some fixed bar. */
  function cohortFor(card) {
    var keys = cohortKeys(card, 5);
    var jobs = [];
    for (var i = 0; i < keys.length; i++) {
      var bits = keys[i].split(':');
      jobs.push(analysedClip(bits[0], bits[1], bits[2]));
    }
    return Promise.all(jobs).then(function (list) {
      var out = [];
      for (var j = 0; j < list.length; j++) if (list[j]) out.push(list[j]);
      return out;
    });
  }

  function cohortKeys(card, limit) {
    var out = [];
    var ready = [];
    for (var key in clipIndex) {
      if (!clipIndex.hasOwnProperty(key)) continue;
      var bits = key.split(':');
      if (bits[1] !== card.langId || bits[0] === card.item.id) continue;
      if (featureCache[key]) ready.push(key); else out.push(key);
    }
    /* already-analysed clips first, so a round never waits on decoding */
    var picked = ready.slice(0, limit);
    for (var i = 0; picked.length < limit && i < out.length; i++) picked.push(out[i]);
    return picked;
  }

  /* Decode the pieces this round will need while she is still listening. */
  function warmReferences(card) {
    var keys = cohortKeys(card, 5);
    var i = -1;
    /* one at a time, spaced out: decoding six clips in a row would stutter
     * the picture on an old iPad */
    (function step() {
      root.setTimeout(function () {
        if (busy && i >= 0) return;          /* she has started; leave the CPU alone */
        if (i < 0) { referenceFor(card); i = 0; step(); return; }
        if (i >= keys.length) return;
        var bits = keys[i].split(':');
        i++;
        analysedClip(bits[0], bits[1], bits[2]).then(step, step);
      }, 140);
    })();
  }

  /* ---- answering back --------------------------------------------------------- */

  function respond(card, verdict) {
    if (!verdict.spoke) {
      /* She said nothing. Not a mistake - just say it once more, softly. */
      setState('again');
      Scheduler.skipped(card.key);
      return pause(260).then(function () {
        return sayWord(card, 0.75);
      }).then(function () { return pause(500); });
    }

    if (verdict.correct) {
      setState('yes');
      A.chimeYes();
      burstSparkles();
      Scheduler.record(card.key, true, verdict.confidence);
      return pause(760).then(function () {
        /* hear it once more, correct, while the good feeling is still there */
        return sayWord(card, 0.85);
      }).then(function () { return pause(420); });
    }

    setState('again');
    A.chimeAgain();
    Scheduler.record(card.key, false, verdict.confidence);
    return pause(320).then(function () {
      return sayWord(card, 0.8);
    }).then(function () { return pause(560); });
  }

  function burstSparkles() {
    if (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var n = 16;
    for (var i = 0; i < n; i++) {
      var s = doc.createElement('div');
      s.className = 'spark';
      var angle = (i / n) * Math.PI * 2 + Math.random() * 0.4;
      var dist = 26 + Math.random() * 22;
      s.style.setProperty('--dx', (Math.cos(angle) * dist).toFixed(1) + 'vmin');
      s.style.setProperty('--dy', (Math.sin(angle) * dist).toFixed(1) + 'vmin');
      s.style.setProperty('--ds', (0.4 + Math.random() * 1.1).toFixed(2));
      s.style.setProperty('--spark-hue', String(Math.floor(30 + Math.random() * 60)));
      s.style.animationDelay = (Math.random() * 120).toFixed(0) + 'ms';
      el.sparkles.appendChild(s);
    }
    root.setTimeout(function () {
      while (el.sparkles.firstChild) el.sparkles.removeChild(el.sparkles.firstChild);
    }, 1300);
  }

  /* ---- odds and ends ---------------------------------------------------------- */

  var STATES = ['boot', 'idle', 'say', 'listen', 'think', 'yes', 'again'];

  function setState(name) {
    for (var i = 0; i < STATES.length; i++) el.body.classList.remove('state-' + STATES[i]);
    el.body.classList.add('state-' + name);
  }

  function pause(ms) {
    return new Promise(function (resolve) { root.setTimeout(resolve, ms); });
  }

  function bindTap(node, fn) {
    var handled = false;
    node.addEventListener('touchend', function (e) {
      handled = true;
      e.preventDefault();
      fn();
      root.setTimeout(function () { handled = false; }, 400);
    }, false);
    node.addEventListener('click', function () { if (!handled) fn(); }, false);
  }

  /* iPads drop background tabs without warning; never sit on unsaved progress */
  function flush() {
    if (saveTimer) { root.clearTimeout(saveTimer); saveTimer = null; }
    if (!Scheduler.isDirty()) return;
    Store.setKV('progress', Scheduler.state());
    Scheduler.clean();
  }

  function saveSoon() {
    if (!Scheduler.isDirty()) return;
    if (saveTimer) root.clearTimeout(saveTimer);
    saveTimer = root.setTimeout(function () {
      Store.setKV('progress', Scheduler.state());
      Scheduler.clean();
    }, 400);
  }

  function onPanelClosed() {
    reloadClips().then(function () {
      setState('idle');
      showNext(false);
    });
  }

  function registerServiceWorker() {
    if (!root.navigator.serviceWorker) return;
    try { root.navigator.serviceWorker.register('sw.js'); } catch (e) { /* file:// */ }
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  root.Alina = root.Alina || {};
  root.Alina.App = {
    reloadClips: reloadClips,
    settings: settings,
    saveSettings: saveSettings
  };
})(this);
