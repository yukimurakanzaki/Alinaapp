/* parent.js - the grown-ups' panel.
 *
 * Hidden behind four quick taps in the top right corner. This is the only
 * place with words in it, and she never gets here: there is no button, no
 * label and no feedback until the fourth tap lands.
 *
 * What it is for: recording your voice and your wife's for each word,
 * checking which words she is finding hard, and the two or three settings
 * that matter.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  var panel = null;
  var cfg = null;
  var A, Mic, Words, Store, Scoring, Scheduler;

  var taps = [];
  var GATE_TAPS = 4;
  var GATE_MS = 2500;

  var uiLang = 'en';
  var uiVoice = 'a';
  var recording = null;      /* { handle, button, itemId } */
  var clipIndex = {};

  function mods() {
    A = root.Alina.Audio; Mic = root.Alina.Mic; Words = root.Alina.Words;
    Store = root.Alina.Store; Scoring = root.Alina.Scoring; Scheduler = root.Alina.Scheduler;
  }

  function attach(options) {
    cfg = options;
    mods();
    panel = doc.getElementById('parent');
    options.gate.addEventListener('touchend', onGateTap, false);
    options.gate.addEventListener('click', onGateTap, false);
  }

  function onGateTap(e) {
    if (e.preventDefault) e.preventDefault();
    var now = Date.now();
    taps.push(now);
    while (taps.length && now - taps[0] > GATE_MS) taps.shift();
    if (taps.length >= GATE_TAPS) { taps = []; open(); }
  }

  /* ---- building the panel ---------------------------------------------------- */

  function open() {
    A.stopEverything();
    Store.listClipKeys().then(function (map) {
      clipIndex = map || {};
      render();
      panel.classList.remove('hidden');
      panel.setAttribute('aria-hidden', 'false');
      panel.scrollTop = 0;
    });
  }

  function close() {
    if (recording) { recording.handle.stop(); recording = null; }
    panel.classList.add('hidden');
    panel.setAttribute('aria-hidden', 'true');
    if (cfg.onClose) cfg.onClose();
  }

  function h(tag, attrs, kids) {
    var node = doc.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!attrs.hasOwnProperty(k)) continue;
        if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k === 'onclick') node.addEventListener('click', attrs[k], false);
        else if (k === 'onchange') node.addEventListener('change', attrs[k], false);
        else node.setAttribute(k, attrs[k]);
      }
    }
    if (kids) for (var i = 0; i < kids.length; i++) if (kids[i]) node.appendChild(kids[i]);
    return node;
  }

  function render() {
    panel.innerHTML = '';
    panel.appendChild(h('button', { 'class': 'close', text: 'Done', onclick: close }));
    panel.appendChild(h('h1', { text: 'Alina - grown-ups' }));
    panel.appendChild(h('p', { text: 'Four taps in the top right corner brings you back here.' }));

    renderStatus();
    renderRecorder();
    renderSettings();
    renderProgress();
  }

  /* ---- status ---------------------------------------------------------------- */

  function renderStatus() {
    panel.appendChild(h('h2', { text: 'This iPad' }));
    var grid = h('div', { 'class': 'grid' });

    var micState = Mic.isOpen() ? 'on' : (Mic.isDenied() ? 'blocked' : 'not asked yet');
    grid.appendChild(tile('Microphone', micState, Mic.isDenied() ? 'warn' : 'ok'));

    A.loadVoices();
    var langs = Words.LANGS;
    for (var i = 0; i < langs.length; i++) {
      var v = A.pickVoice(langs[i].bcp47);
      var recorded = countClips(langs[i].id);
      grid.appendChild(tile(
        langs[i].label,
        v ? (v.name || 'voice ready') : (recorded ? 'recordings only' : 'no voice'),
        v || recorded ? 'ok' : 'warn',
        recorded + ' of ' + (Words.count * 2) + ' recordings'
      ));
    }
    panel.appendChild(grid);

    var mute = [];
    for (i = 0; i < langs.length; i++) {
      if (settings().langs[langs[i].id] === false) continue;
      if (!A.pickVoice(langs[i].bcp47) && !countClips(langs[i].id)) mute.push(langs[i].label);
    }
    if (mute.length) {
      panel.appendChild(h('p', {
        'class': 'warn',
        text: mute.join(' and ') + ': this iPad has no voice installed and you have not recorded anything yet, ' +
          'so those words cannot be said out loud. Add the voice in Settings > Accessibility > Spoken Content > Voices, ' +
          'or record them below.'
      }));
    }

    if (Mic.isDenied()) {
      panel.appendChild(h('p', {
        'class': 'warn',
        text: 'Without the microphone she can still hear every word, but the app cannot tell whether she said it back. Allow it in Settings > Safari > Microphone, then reload.'
      }));
    }

    Store.usage().then(function (est) {
      if (!est || !est.usage) return;
      panel.appendChild(h('p', {
        text: 'Stored on this iPad: ' + Math.round(est.usage / 1024) + ' KB' +
          (est.quota ? ' of about ' + Math.round(est.quota / 1048576) + ' MB available.' : '.')
      }));
    });
  }

  function settings() { return cfg.settings; }

  function tile(label, value, cls, sub) {
    return h('div', { 'class': 'tile' }, [
      h('b', { text: value, 'class': cls || '' }),
      h('small', { text: label }),
      sub ? h('p', { text: sub }) : null
    ]);
  }

  function countClips(langId) {
    var n = 0;
    for (var key in clipIndex) {
      if (clipIndex.hasOwnProperty(key) && key.split(':')[1] === langId) n++;
    }
    return n;
  }

  /* ---- recording ------------------------------------------------------------- */

  function renderRecorder() {
    panel.appendChild(h('h2', { text: 'Your voices' }));
    panel.appendChild(h('p', {
      text: 'Recorded words are what she hears, and they are also what her answer is compared against - ' +
        'the more of a language you record, the better the app can tell a right answer from a wrong one. ' +
        'Say the word on its own, close to the iPad, and leave a beat of quiet either side.'
    }));

    var langSel = h('select', {
      onchange: function (e) { uiLang = e.target.value; render(); }
    });
    for (var i = 0; i < Words.LANGS.length; i++) {
      var o = h('option', { value: Words.LANGS[i].id, text: Words.LANGS[i].label });
      if (Words.LANGS[i].id === uiLang) o.setAttribute('selected', 'selected');
      langSel.appendChild(o);
    }

    var voiceSel = h('select', {
      onchange: function (e) { uiVoice = e.target.value; render(); }
    });
    var voices = [['a', 'Voice 1 (you)'], ['b', 'Voice 2 (your wife)']];
    for (i = 0; i < voices.length; i++) {
      var vo = h('option', { value: voices[i][0], text: voices[i][1] });
      if (voices[i][0] === uiVoice) vo.setAttribute('selected', 'selected');
      voiceSel.appendChild(vo);
    }

    var bar = h('div', { style: 'display:flex;gap:10px;align-items:center;margin:10px 0' },
      [langSel, voiceSel]);
    panel.appendChild(bar);

    var meter = h('div', { 'class': 'level' }, [h('i', { id: 'rec-level' })]);
    panel.appendChild(meter);

    var list = h('div');
    for (i = 0; i < Words.items.length; i++) list.appendChild(wordRow(Words.items[i]));
    panel.appendChild(list);
  }

  function wordRow(item) {
    var word = item.words[uiLang];
    var key = item.id + ':' + uiLang + ':' + uiVoice;
    var has = !!clipIndex[key];

    var recBtn = h('button', {
      'class': 'rec' + (has ? ' has' : ''),
      text: has ? 'Rerecord' : 'Record'
    });
    recBtn.addEventListener('click', function () { toggleRecord(item, recBtn); }, false);

    var kids = [
      h('span', { 'class': 'emoji', text: item.emoji }),
      h('span', { 'class': 'word' }, [
        h('b', { text: word.text }),
        h('small', { text: word.roman !== word.text ? word.roman + ' · ' + item.id : item.id })
      ]),
      recBtn
    ];

    if (has) {
      kids.push(h('button', {
        'class': 'play', text: 'Play',
        onclick: function () { previewClip(item.id, uiLang, uiVoice); }
      }));
      kids.push(h('button', {
        'class': 'del', text: 'x',
        onclick: function () { removeClip(item, key); }
      }));
    }

    return h('div', { 'class': 'row', id: 'row-' + item.id }, kids);
  }

  function toggleRecord(item, button) {
    if (recording) {
      var was = recording;
      recording = null;
      was.handle.stop();
      was.button.classList.remove('armed');
      was.button.textContent = 'Saving...';
      if (was.itemId === item.id) return;    /* that tap was the stop */
    }
    A.unlock();
    Mic.open().then(function (ok) {
      if (!ok) { button.textContent = 'No mic'; return; }
      button.classList.add('armed');
      button.textContent = 'Stop';
      var handle = Mic.record({
        maxMs: 4000,
        onLevel: function (rms) {
          var bar = doc.getElementById('rec-level');
          if (bar) bar.style.width = Math.min(100, Math.round(rms * 400)) + '%';
        }
      });
      recording = { handle: handle, button: button, itemId: item.id };
      handle.promise.then(function (res) {
        recording = null;
        var bar = doc.getElementById('rec-level');
        if (bar) bar.style.width = '0%';
        if (!res || !res.samples || !res.samples.length) { button.textContent = 'Record'; button.classList.remove('armed'); return; }
        saveRecording(item, res.samples, res.sampleRate, button);
      });
    });
  }

  /* Trim the quiet either side before storing: the reference should be the
   * word, not the room. */
  function trim(samples, sampleRate) {
    var at16k = Scoring.resample(samples, sampleRate);
    var ep = Scoring.endpoint(at16k);
    if (!ep) return samples;
    var scale = sampleRate / Scoring.SR;
    var pad = Math.round(0.06 * sampleRate);
    var start = Math.max(0, Math.round(ep.start * scale) - pad);
    var end = Math.min(samples.length, Math.round(ep.end * scale) + pad);
    if (end - start < sampleRate * 0.12) return samples;
    return samples.subarray(start, end);
  }

  function saveRecording(item, samples, sampleRate, button) {
    var clean = trim(samples, sampleRate);
    var blob = A.encodeWav(clean, sampleRate);
    A.forgetBuffer(item.id, uiLang, uiVoice);
    Store.putClip(item.id, uiLang, uiVoice, blob, sampleRate).then(function () {
      clipIndex[item.id + ':' + uiLang + ':' + uiVoice] = true;
      button.classList.remove('armed');
      button.classList.add('has');
      button.textContent = 'Rerecord';
      var row = doc.getElementById('row-' + item.id);
      if (row && row.parentNode) row.parentNode.replaceChild(wordRow(item), row);
      previewClip(item.id, uiLang, uiVoice);
      if (cfg.reloadClips) cfg.reloadClips();
    })['catch'](function () {
      button.classList.remove('armed');
      button.textContent = 'Failed';
    });
  }

  function previewClip(itemId, langId, voice) {
    Store.getClip(itemId, langId, voice).then(function (rec) {
      if (!rec || !rec.blob) return;
      return A.bufferFor(itemId, langId, voice, rec.blob).then(function (buf) {
        return A.playBuffer(buf, 1);
      });
    })['catch'](function () { /* ignore */ });
  }

  function removeClip(item, key) {
    Store.deleteClip(item.id, uiLang, uiVoice).then(function () {
      delete clipIndex[key];
      A.forgetBuffer(item.id, uiLang, uiVoice);
      var row = doc.getElementById('row-' + item.id);
      if (row && row.parentNode) row.parentNode.replaceChild(wordRow(item), row);
      if (cfg.reloadClips) cfg.reloadClips();
    });
  }

  /* ---- settings --------------------------------------------------------------- */

  function renderSettings() {
    panel.appendChild(h('h2', { text: 'Settings' }));

    panel.appendChild(h('p', { text: 'How close her answer has to be before the app says yes.' }));
    var sens = h('select', {
      onchange: function (e) { cfg.settings.sensitivity = e.target.value; cfg.saveSettings(); }
    });
    var opts = [
      ['forgiving', 'Forgiving - any real try counts'],
      ['normal', 'Normal'],
      ['strict', 'Strict - has to be close']
    ];
    for (var i = 0; i < opts.length; i++) {
      var o = h('option', { value: opts[i][0], text: opts[i][1] });
      if (cfg.settings.sensitivity === opts[i][0]) o.setAttribute('selected', 'selected');
      sens.appendChild(o);
    }
    panel.appendChild(sens);

    panel.appendChild(h('p', { text: 'Languages in the rotation.' }));
    var langBox = h('div');
    for (i = 0; i < Words.LANGS.length; i++) {
      (function (lang) {
        var id = 'lang-' + lang.id;
        var cb = h('input', { type: 'checkbox', id: id });
        if (cfg.settings.langs[lang.id] !== false) cb.checked = true;
        cb.addEventListener('change', function () {
          cfg.settings.langs[lang.id] = cb.checked;
          cfg.saveSettings();
        }, false);
        var label = h('label', { 'for': id, style: 'margin-right:16px' }, [cb, doc.createTextNode(' ' + lang.label)]);
        langBox.appendChild(label);
      })(Words.LANGS[i]);
    }
    panel.appendChild(langBox);

    panel.appendChild(h('p', { text: 'How long she gets to answer: ' + Math.round(cfg.settings.listenMs / 100) / 10 + ' s' }));
    var slider = h('input', { type: 'range', min: '2000', max: '7000', step: '500', value: String(cfg.settings.listenMs) });
    slider.addEventListener('change', function () {
      cfg.settings.listenMs = parseInt(slider.value, 10);
      cfg.saveSettings();
      render();
    }, false);
    panel.appendChild(slider);
  }

  /* ---- progress ---------------------------------------------------------------- */

  function renderProgress() {
    panel.appendChild(h('h2', { text: 'How she is doing' }));
    var s = Scheduler.summary();
    panel.appendChild(h('p', {
      text: s.counter + ' pictures so far. ' + s.poolSize + ' of ' + Words.count +
        ' objects in play - new ones join as the current ones settle.'
    }));

    var grid = h('div', { 'class': 'grid' });
    for (var i = 0; i < Words.LANGS.length; i++) {
      var lang = Words.LANGS[i];
      var b = s.byLang[lang.id];
      var pct = b.attempts ? Math.round(b.got / b.attempts * 100) : 0;
      grid.appendChild(h('div', { 'class': 'tile' }, [
        h('b', { text: b.solid + '/' + Words.count }),
        h('small', { text: lang.label + ' solid' }),
        h('div', { 'class': 'bar' }, [h('i', { style: 'width:' + Math.round(b.solid / Words.count * 100) + '%' })]),
        h('p', { text: b.attempts ? pct + '% said back, ' + b.attempts + ' tries' : 'not started' })
      ]));
    }
    panel.appendChild(grid);

    if (s.weakest.length) {
      panel.appendChild(h('h2', { text: 'Coming round again' }));
      var list = h('div');
      for (i = 0; i < s.weakest.length; i++) {
        var w = s.weakest[i];
        var item = Words.get(w.itemId);
        var word = item.words[w.langId];
        list.appendChild(h('div', { 'class': 'row' }, [
          h('span', { 'class': 'emoji', text: item.emoji }),
          h('span', { 'class': 'word' }, [
            h('b', { text: word.text }),
            h('small', { text: Words.lang(w.langId).label + ' · ' + w.got + ' of ' + w.seen })
          ]),
          h('div', { style: 'width:80px' }, [
            h('div', { 'class': 'bar' }, [h('i', { style: 'width:' + Math.round(w.strength * 100) + '%' })])
          ])
        ]));
      }
      panel.appendChild(list);
    }

    var reset = h('button', {
      'class': 'del',
      style: 'margin-top:22px',
      text: 'Start her progress over',
      onclick: function () {
        if (!root.confirm('Clear everything she has learned so far? Recordings are kept.')) return;
        Scheduler.reset();
        Store.setKV('progress', Scheduler.state());
        render();
      }
    });
    panel.appendChild(reset);
  }

  root.Alina = root.Alina || {};
  root.Alina.Parent = { attach: attach, open: open, close: close };
})(this);
