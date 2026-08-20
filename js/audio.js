/* audio.js - playing words and making sounds.
 *
 * Words come from one of two places: a recording of a grown-up (preferred,
 * stored in IndexedDB) or the iPad's own speech synthesiser. Everything
 * else - the chimes, the little listening tick - is generated with
 * oscillators so there are no sound files to download.
 *
 * iOS only lets audio start inside a touch, so unlock() is called from the
 * first tap and warms up both the AudioContext and the synthesiser.
 */
(function (root) {
  'use strict';

  var ctx = null;
  var master = null;
  var unlocked = false;
  var voicesReady = false;
  var voiceList = [];
  var bufferCache = {};

  function context() {
    if (ctx) return ctx;
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 1;
    master.connect(ctx.destination);
    return ctx;
  }

  function resume() {
    var c = context();
    if (c && c.state === 'suspended' && c.resume) { try { c.resume(); } catch (e) { /* ignore */ } }
    return c;
  }

  /* Call from a real touch handler. Safe to call repeatedly. */
  function unlock() {
    var c = resume();
    if (!c) return false;
    if (!unlocked) {
      var buf = c.createBuffer(1, 1, c.sampleRate);
      var src = c.createBufferSource();
      src.buffer = buf;
      src.connect(master);
      if (src.start) src.start(0); else if (src.noteOn) src.noteOn(0);
      /* the synthesiser also needs a first utterance inside a gesture */
      if (root.speechSynthesis && root.SpeechSynthesisUtterance) {
        try {
          var u = new root.SpeechSynthesisUtterance(' ');
          u.volume = 0;
          root.speechSynthesis.speak(u);
        } catch (e) { /* ignore */ }
      }
      unlocked = true;
    }
    return true;
  }

  function isUnlocked() { return unlocked; }

  /* ---- speech synthesis --------------------------------------------------- */

  function loadVoices() {
    if (!root.speechSynthesis) return [];
    voiceList = root.speechSynthesis.getVoices() || [];
    voicesReady = voiceList.length > 0;
    return voiceList;
  }

  if (root.speechSynthesis) {
    loadVoices();
    if (typeof root.speechSynthesis.addEventListener === 'function') {
      root.speechSynthesis.addEventListener('voiceschanged', loadVoices);
    } else {
      root.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }

  function pickVoice(bcp47) {
    if (!voicesReady) loadVoices();
    var base = bcp47.split('-')[0].toLowerCase();
    var exact = null, loose = null;
    for (var i = 0; i < voiceList.length; i++) {
      var v = voiceList[i];
      var lang = (v.lang || '').replace('_', '-').toLowerCase();
      if (lang === bcp47.toLowerCase()) { if (!exact || v.localService) exact = v; }
      else if (lang.split('-')[0] === base) { if (!loose || v.localService) loose = v; }
    }
    return exact || loose;
  }

  function hasVoice(bcp47) { return !!pickVoice(bcp47); }

  function speak(text, bcp47, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      if (!root.speechSynthesis || !root.SpeechSynthesisUtterance) { resolve(false); return; }
      var done = false;
      function finish(ok) { if (!done) { done = true; resolve(ok); } }
      try { root.speechSynthesis.cancel(); } catch (e) { /* ignore */ }
      var u = new root.SpeechSynthesisUtterance(text);
      var v = pickVoice(bcp47);
      if (v) u.voice = v;
      u.lang = bcp47;
      u.rate = opts.rate !== undefined ? opts.rate : 0.78;   /* slow, for a toddler */
      u.pitch = opts.pitch !== undefined ? opts.pitch : 1.05;
      u.volume = opts.volume !== undefined ? opts.volume : 1;
      u.onend = function () { finish(true); };
      u.onerror = function () { finish(false); };
      try { root.speechSynthesis.speak(u); } catch (e) { finish(false); return; }
      /* iOS sometimes never fires onend; do not let the round hang on it */
      var guessMs = 900 + text.length * 220;
      root.setTimeout(function () { finish(true); }, Math.min(6000, guessMs));
    });
  }

  /* ---- recorded clips ----------------------------------------------------- */

  function decodeBlob(blob) {
    var c = context();
    if (!c) return Promise.reject(new Error('no audio context'));
    return blobToArrayBuffer(blob).then(function (ab) {
      return new Promise(function (resolve, reject) {
        var p = c.decodeAudioData(ab, resolve, reject);
        /* newer Safari returns a promise instead of using the callbacks */
        if (p && typeof p.then === 'function') p.then(resolve, reject);
      });
    });
  }

  function blobToArrayBuffer(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error || new Error('read failed')); };
      fr.readAsArrayBuffer(blob);
    });
  }

  function cacheKey(itemId, langId, voice) { return itemId + ':' + langId + ':' + (voice || 'a'); }

  function bufferFor(itemId, langId, voice, blob) {
    var key = cacheKey(itemId, langId, voice);
    if (bufferCache[key]) return Promise.resolve(bufferCache[key]);
    return decodeBlob(blob).then(function (buf) {
      bufferCache[key] = buf;
      return buf;
    });
  }

  function forgetBuffer(itemId, langId, voice) {
    delete bufferCache[cacheKey(itemId, langId, voice)];
  }

  function playBuffer(buf, gain) {
    return new Promise(function (resolve) {
      var c = resume();
      if (!c || !buf) { resolve(false); return; }
      var src = c.createBufferSource();
      src.buffer = buf;
      var g = c.createGain();
      g.gain.value = gain === undefined ? 1 : gain;
      src.connect(g); g.connect(master);
      var done = false;
      src.onended = function () { if (!done) { done = true; resolve(true); } };
      if (src.start) src.start(0); else src.noteOn(0);
      root.setTimeout(function () { if (!done) { done = true; resolve(true); } },
        Math.ceil(buf.duration * 1000) + 400);
    });
  }

  /* ---- generated sounds ---------------------------------------------------- */

  function tone(freq, startAt, durSec, peak, type) {
    var c = context();
    if (!c) return;
    var t0 = c.currentTime + startAt;
    var osc = c.createOscillator();
    var g = c.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);
    osc.connect(g); g.connect(master);
    if (osc.start) osc.start(t0); else osc.noteOn(t0);
    if (osc.stop) osc.stop(t0 + durSec + 0.05); else osc.noteOff(t0 + durSec + 0.05);
  }

  /* bright rising arpeggio - she got it */
  function chimeYes() {
    resume();
    tone(784.0, 0.00, 0.28, 0.16);
    tone(987.8, 0.09, 0.30, 0.14);
    tone(1318.5, 0.18, 0.42, 0.12);
  }

  /* warm, low, never a buzzer - we are about to say the word again */
  function chimeAgain() {
    resume();
    tone(392.0, 0.00, 0.34, 0.10);
    tone(329.6, 0.10, 0.40, 0.08);
  }

  /* soft tick as the listening ring appears */
  function tick() {
    resume();
    tone(1046.5, 0, 0.09, 0.05, 'triangle');
  }

  function stopEverything() {
    if (root.speechSynthesis) { try { root.speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
  }

  /* ---- WAV encode / decode (recording storage) ----------------------------- */

  function encodeWav(samples, sampleRate) {
    var len = samples.length;
    var buffer = new ArrayBuffer(44 + len * 2);
    var view = new DataView(buffer);
    function str(off, s) { for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); }
    str(0, 'RIFF');
    view.setUint32(4, 36 + len * 2, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    str(36, 'data');
    view.setUint32(40, len * 2, true);
    var off = 44;
    for (var i = 0; i < len; i++) {
      var s = samples[i];
      if (s > 1) s = 1; else if (s < -1) s = -1;
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      off += 2;
    }
    return new Blob([view], { type: 'audio/wav' });
  }

  /* Decode a stored clip back to mono float samples for the scorer. */
  function blobToSamples(blob) {
    return decodeBlob(blob).then(function (buf) {
      var ch = buf.numberOfChannels;
      var out = buf.getChannelData(0);
      if (ch > 1) {
        var mixed = new Float32Array(out.length);
        for (var c2 = 0; c2 < ch; c2++) {
          var data = buf.getChannelData(c2);
          for (var i = 0; i < out.length; i++) mixed[i] += data[i] / ch;
        }
        out = mixed;
      }
      return { samples: out, sampleRate: buf.sampleRate, duration: buf.duration };
    });
  }

  root.Alina = root.Alina || {};
  root.Alina.Audio = {
    context: context,
    resume: resume,
    unlock: unlock,
    isUnlocked: isUnlocked,
    speak: speak,
    hasVoice: hasVoice,
    pickVoice: pickVoice,
    loadVoices: loadVoices,
    voices: function () { return voiceList; },
    bufferFor: bufferFor,
    forgetBuffer: forgetBuffer,
    playBuffer: playBuffer,
    decodeBlob: decodeBlob,
    blobToSamples: blobToSamples,
    encodeWav: encodeWav,
    chimeYes: chimeYes,
    chimeAgain: chimeAgain,
    tick: tick,
    stopEverything: stopEverything
  };
})(this);
