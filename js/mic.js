/* mic.js - listening.
 *
 * One microphone stream is opened once and kept open for the whole session,
 * so there is no permission pause between pictures. Capture runs through a
 * ScriptProcessorNode rather than an AudioWorklet because old iPads have no
 * worklets.
 *
 * listen() waits for her to start, then stops when she stops - or gives up
 * quietly if she says nothing at all.
 */
(function (root) {
  'use strict';

  var Audio = null;
  var stream = null;
  var source = null;
  var processor = null;
  var sink = null;
  var sampleRate = 44100;

  var capturing = false;
  var chunks = [];
  var captured = 0;
  var noiseFloor = 0.004;
  var levelCb = null;
  var lastLevel = 0;
  var denied = false;

  function A() {
    if (!Audio) Audio = root.Alina.Audio;
    return Audio;
  }

  function supported() {
    return !!(root.navigator && (root.navigator.mediaDevices || root.navigator.webkitGetUserMedia ||
      root.navigator.getUserMedia));
  }

  function getStream() {
    var constraints = {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    };
    if (root.navigator.mediaDevices && root.navigator.mediaDevices.getUserMedia) {
      return root.navigator.mediaDevices.getUserMedia(constraints);
    }
    var legacy = root.navigator.getUserMedia || root.navigator.webkitGetUserMedia ||
      root.navigator.mozGetUserMedia;
    if (!legacy) return Promise.reject(new Error('no getUserMedia'));
    return new Promise(function (resolve, reject) {
      legacy.call(root.navigator, constraints, resolve, reject);
    });
  }

  /* Open the microphone. Resolves false if she (or the iPad) says no - the
   * app still works, it just cannot tell whether the word came back. */
  function open() {
    if (stream) return Promise.resolve(true);
    if (denied) return Promise.resolve(false);
    if (!supported()) { denied = true; return Promise.resolve(false); }
    var ctx = A().context();
    if (!ctx) { denied = true; return Promise.resolve(false); }
    return getStream().then(function (s) {
      stream = s;
      sampleRate = ctx.sampleRate;
      source = ctx.createMediaStreamSource(s);
      processor = ctx.createScriptProcessor ? ctx.createScriptProcessor(2048, 1, 1)
        : ctx.createJavaScriptNode(2048, 1, 1);
      processor.onaudioprocess = onAudio;
      /* the processor only runs if it reaches the destination, so send it
       * through a silent gain node */
      sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(processor);
      processor.connect(sink);
      sink.connect(ctx.destination);
      return true;
    })['catch'](function () {
      denied = true;
      return false;
    });
  }

  function isOpen() { return !!stream; }
  function isDenied() { return denied; }

  function onAudio(e) {
    var input = e.inputBuffer.getChannelData(0);
    var sum = 0;
    for (var i = 0; i < input.length; i++) sum += input[i] * input[i];
    var rms = Math.sqrt(sum / input.length);
    lastLevel = rms;

    if (!capturing) {
      /* track the room while we are not listening to anything in particular */
      noiseFloor = noiseFloor * 0.95 + rms * 0.05;
      if (noiseFloor < 0.0015) noiseFloor = 0.0015;
    } else {
      var copy = new Float32Array(input.length);
      copy.set(input);
      chunks.push(copy);
      captured += input.length;
    }
    if (levelCb) levelCb(rms, noiseFloor);
  }

  function drain() {
    var out = new Float32Array(captured);
    var off = 0;
    for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
    chunks = [];
    captured = 0;
    return out;
  }

  function threshold() {
    var t = noiseFloor * 3.5;
    return t < 0.006 ? 0.006 : t;
  }

  /* Listen for one answer.
   * opts: { maxMs, waitMs, silenceMs, minSpeechMs, onLevel } */
  function listen(opts) {
    opts = opts || {};
    var maxMs = opts.maxMs || 4000;
    var waitMs = opts.waitMs || 2600;        /* how long to wait for her to start */
    var silenceMs = opts.silenceMs || 700;   /* quiet gap that ends the answer */
    var minSpeechMs = opts.minSpeechMs || 120;

    if (!stream) {
      return Promise.resolve({ samples: null, sampleRate: sampleRate, spoke: false, reason: 'no-mic' });
    }

    return new Promise(function (resolve) {
      var started = Date.now();
      var onsetAt = 0;
      var lastLoudAt = 0;
      var speechMs = 0;
      var finished = false;
      var thresh = threshold();

      chunks = [];
      captured = 0;
      capturing = true;
      levelCb = function (rms) {
        if (opts.onLevel) opts.onLevel(rms, thresh);
        var now = Date.now();
        if (rms >= thresh) {
          if (!onsetAt) onsetAt = now;
          lastLoudAt = now;
        }
        if (onsetAt) speechMs = lastLoudAt - onsetAt;
      };

      var timer = root.setInterval(function () {
        var now = Date.now();
        var elapsed = now - started;
        if (!onsetAt && elapsed > waitMs) { finish(false, 'quiet'); return; }
        if (onsetAt) {
          if (now - lastLoudAt > silenceMs) {
            if (speechMs >= minSpeechMs) { finish(true, 'done'); return; }
            /* a door, a chair, a knock on the table - keep waiting for her */
            onsetAt = 0;
            speechMs = 0;
            return;
          }
          if (now - onsetAt > maxMs) { finish(true, 'long'); return; }
        }
        if (elapsed > waitMs + maxMs) { finish(!!onsetAt, 'timeout'); }
      }, 60);

      function finish(spoke, reason) {
        if (finished) return;
        finished = true;
        root.clearInterval(timer);
        capturing = false;
        levelCb = null;
        var samples = drain();
        resolve({
          samples: samples,
          sampleRate: sampleRate,
          spoke: spoke,
          reason: reason,
          noiseFloor: noiseFloor
        });
      }
    });
  }

  /* Open-ended recording for the grown-ups' panel: returns a handle with
   * stop(), which resolves to the captured audio. */
  function record(opts) {
    opts = opts || {};
    var maxMs = opts.maxMs || 5000;
    var stopped = false;
    var resolveFn = null;
    var promise = new Promise(function (res) { resolveFn = res; });

    if (!stream) {
      return { promise: Promise.resolve(null), stop: function () {} };
    }

    chunks = [];
    captured = 0;
    capturing = true;
    levelCb = opts.onLevel || null;

    var timer = root.setTimeout(function () { stop(); }, maxMs);

    function stop() {
      if (stopped) return;
      stopped = true;
      root.clearTimeout(timer);
      capturing = false;
      levelCb = null;
      var samples = drain();
      resolveFn({ samples: samples, sampleRate: sampleRate });
    }

    return { promise: promise, stop: stop };
  }

  function close() {
    capturing = false;
    levelCb = null;
    if (processor) { try { processor.disconnect(); } catch (e) { /* ignore */ } processor = null; }
    if (sink) { try { sink.disconnect(); } catch (e) { /* ignore */ } sink = null; }
    if (source) { try { source.disconnect(); } catch (e) { /* ignore */ } source = null; }
    if (stream) {
      var tracks = stream.getTracks ? stream.getTracks() : [];
      for (var i = 0; i < tracks.length; i++) { try { tracks[i].stop(); } catch (e) { /* ignore */ } }
      stream = null;
    }
  }

  root.Alina = root.Alina || {};
  root.Alina.Mic = {
    supported: supported,
    open: open,
    isOpen: isOpen,
    isDenied: isDenied,
    listen: listen,
    record: record,
    close: close,
    level: function () { return lastLevel; },
    sampleRate: function () { return sampleRate; }
  };
})(this);
