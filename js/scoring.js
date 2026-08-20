/* scoring.js - deciding whether she said it back.
 *
 * Everything here runs on the device with no network. The pipeline is:
 *   resample to 16 kHz -> trim silence -> log-mel frames -> mean normalise
 *   -> DTW against the grown-up's recording of the same word.
 *
 * When there is a recording to compare against we get a real similarity.
 * When the word was spoken by the synthesiser there is nothing to compare
 * against, so we fall back to "did she say something of about the right
 * length" - deliberately generous, because for a three year old a wrong
 * "no" costs far more than a wrong "yes".
 */
(function (root) {
  'use strict';

  var SR = 16000;
  var FRAME = 400;   /* 25 ms */
  var HOP = 160;     /* 10 ms */
  var NFFT = 512;
  var NMEL = 24;
  var FMIN = 80;
  var FMAX = 7000;
  var PREEMPH = 0.97;
  var DIM = NMEL * 2;          /* mel bands plus their frame-to-frame change */
  var DELTA_WEIGHT = 0.7;

  /* ---- small FFT (iterative radix-2, real input) ------------------------ */

  var cosTab = null, sinTab = null, revTab = null;

  function initTables() {
    if (cosTab) return;
    cosTab = new Float32Array(NFFT / 2);
    sinTab = new Float32Array(NFFT / 2);
    for (var i = 0; i < NFFT / 2; i++) {
      cosTab[i] = Math.cos(-2 * Math.PI * i / NFFT);
      sinTab[i] = Math.sin(-2 * Math.PI * i / NFFT);
    }
    revTab = new Uint16Array(NFFT);
    var bits = Math.round(Math.log(NFFT) / Math.LN2);
    for (var n = 0; n < NFFT; n++) {
      var r = 0;
      for (var b = 0; b < bits; b++) { r = (r << 1) | ((n >> b) & 1); }
      revTab[n] = r;
    }
  }

  /* in-place FFT of re/im, length NFFT; returns power spectrum (NFFT/2+1) */
  function powerSpectrum(re, im, out) {
    initTables();
    var i, j;
    for (i = 0; i < NFFT; i++) {
      j = revTab[i];
      if (j > i) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr;
        var ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (var size = 2; size <= NFFT; size <<= 1) {
      var half = size >> 1;
      var step = NFFT / size;
      for (i = 0; i < NFFT; i += size) {
        for (j = 0; j < half; j++) {
          var k = j * step;
          var c = cosTab[k], s = sinTab[k];
          var a = i + j, b = a + half;
          var xr = re[b] * c - im[b] * s;
          var xi = re[b] * s + im[b] * c;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
    for (i = 0; i <= NFFT / 2; i++) out[i] = re[i] * re[i] + im[i] * im[i];
    return out;
  }

  /* ---- mel filterbank ---------------------------------------------------- */

  var melBank = null;

  function hzToMel(f) { return 2595 * Math.log(1 + f / 700) / Math.LN10; }
  function melToHz(m) { return 700 * (Math.pow(10, m / 2595) - 1); }

  function buildMelBank() {
    if (melBank) return melBank;
    var nBins = NFFT / 2 + 1;
    var lo = hzToMel(FMIN), hi = hzToMel(FMAX);
    var pts = [];
    for (var i = 0; i < NMEL + 2; i++) {
      pts.push(Math.floor((NFFT + 1) * melToHz(lo + (hi - lo) * i / (NMEL + 1)) / SR));
    }
    melBank = [];
    for (var m = 1; m <= NMEL; m++) {
      var start = pts[m - 1], mid = pts[m], end = pts[m + 1];
      if (mid === start) mid = start + 1;
      if (end === mid) end = mid + 1;
      if (end > nBins - 1) end = nBins - 1;
      var w = { start: start, end: end, weights: new Float32Array(Math.max(0, end - start + 1)) };
      for (var b = start; b <= end; b++) {
        var v = b < mid ? (b - start) / (mid - start) : (end - b) / (end - mid);
        w.weights[b - start] = v > 0 ? v : 0;
      }
      melBank.push(w);
    }
    return melBank;
  }

  /* ---- resampling -------------------------------------------------------- */

  function resample(samples, fromRate) {
    if (!fromRate || fromRate === SR) return samples;
    var ratio = fromRate / SR;
    var outLen = Math.floor(samples.length / ratio);
    var out = new Float32Array(outLen);
    /* box filter over the source span keeps aliasing down without a real
     * low-pass; good enough for 24 mel bands. */
    for (var i = 0; i < outLen; i++) {
      var s = i * ratio, e = s + ratio;
      var i0 = Math.floor(s), i1 = Math.min(samples.length - 1, Math.floor(e));
      var sum = 0, n = 0;
      for (var k = i0; k <= i1; k++) { sum += samples[k]; n++; }
      out[i] = n ? sum / n : 0;
    }
    return out;
  }

  /* ---- energy / endpointing ---------------------------------------------- */

  function frameEnergiesDb(x) {
    var n = Math.max(0, Math.floor((x.length - FRAME) / HOP) + 1);
    var db = new Float32Array(n);
    for (var f = 0; f < n; f++) {
      var off = f * HOP, sum = 0;
      for (var i = 0; i < FRAME; i++) { var v = x[off + i]; sum += v * v; }
      db[f] = 10 * Math.log((sum / FRAME) + 1e-12) / Math.LN10;
    }
    return db;
  }

  function percentile(arr, p) {
    if (!arr.length) return -120;
    var copy = Array.prototype.slice.call(arr);
    copy.sort(function (a, b) { return a - b; });
    var idx = Math.min(copy.length - 1, Math.max(0, Math.round((copy.length - 1) * p)));
    return copy[idx];
  }

  /* Returns the speech region, or null when the frame never rises above the
   * room noise (she stayed quiet). */
  function endpoint(x) {
    var db = frameEnergiesDb(x);
    if (db.length < 4) return null;
    var noise = percentile(db, 0.1);
    var peak = percentile(db, 0.98);
    var span = peak - noise;
    if (span < 8) return null;                    /* nothing louder than the room */
    var thresh = noise + Math.max(6, span * 0.35);
    var first = -1, last = -1, voiced = 0;
    for (var f = 0; f < db.length; f++) {
      if (db[f] >= thresh) {
        voiced++;
        if (first < 0) first = f;
        last = f;
      }
    }
    if (first < 0 || voiced < 5) return null;     /* a click or a bump, not a word */
    var pad = 4;
    var s = Math.max(0, (first - pad) * HOP);
    var e = Math.min(x.length, (last + pad) * HOP + FRAME);
    return {
      start: s,
      end: e,
      durationMs: (e - s) / SR * 1000,
      voicedFrames: voiced,
      snrDb: span,
      peakDb: peak
    };
  }

  /* ---- features ---------------------------------------------------------- */

  function logMel(x) {
    buildMelBank();
    var n = Math.max(0, Math.floor((x.length - FRAME) / HOP) + 1);
    var frames = [];
    var re = new Float32Array(NFFT), im = new Float32Array(NFFT);
    var spec = new Float32Array(NFFT / 2 + 1);
    var win = new Float32Array(FRAME);
    for (var i = 0; i < FRAME; i++) win[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (FRAME - 1));
    for (var f = 0; f < n; f++) {
      var off = f * HOP;
      for (i = 0; i < NFFT; i++) { re[i] = 0; im[i] = 0; }
      var prev = off > 0 ? x[off - 1] : 0;
      for (i = 0; i < FRAME; i++) {
        var s = x[off + i] - PREEMPH * prev;
        prev = x[off + i];
        re[i] = s * win[i];
      }
      powerSpectrum(re, im, spec);
      var vec = new Float32Array(NMEL);
      for (var m = 0; m < NMEL; m++) {
        var bank = melBank[m], sum = 0;
        for (var b = bank.start; b <= bank.end; b++) sum += spec[b] * bank.weights[b - bank.start];
        vec[m] = Math.log(sum + 1e-10);
      }
      frames.push(vec);
    }
    return frames;
  }

  /* Subtract the per-band mean and scale to unit norm: this throws away the
   * differences between a grown-up's microphone-distance/voice and hers, and
   * keeps the shape of the word.
   *
   * Then append the frame-to-frame change (delta coefficients). Without them
   * two different words that happen to share a vowel can be stretched onto
   * each other; with them, the *order* of what happens has to match too. */
  function normalise(frames) {
    if (!frames.length) return frames;
    var mean = new Float32Array(NMEL);
    var i, m;
    for (i = 0; i < frames.length; i++) for (m = 0; m < NMEL; m++) mean[m] += frames[i][m];
    for (m = 0; m < NMEL; m++) mean[m] /= frames.length;

    var statics = [];
    for (i = 0; i < frames.length; i++) {
      var v = new Float32Array(NMEL), norm = 0;
      for (m = 0; m < NMEL; m++) { v[m] = frames[i][m] - mean[m]; norm += v[m] * v[m]; }
      norm = Math.sqrt(norm) || 1;
      for (m = 0; m < NMEL; m++) v[m] /= norm;
      statics.push(v);
    }

    var out = [];
    var last = statics.length - 1;
    for (i = 0; i <= last; i++) {
      var prev = statics[i > 0 ? i - 1 : 0];
      var nextF = statics[i < last ? i + 1 : last];
      var full = new Float32Array(DIM);
      var dnorm = 0;
      for (m = 0; m < NMEL; m++) {
        full[m] = statics[i][m];
        var d = (nextF[m] - prev[m]) * 0.5;
        full[NMEL + m] = d;
        dnorm += d * d;
      }
      /* deltas carry less weight than the spectrum itself, but enough that a
       * steady vowel cannot pass for a consonant running into one */
      dnorm = Math.sqrt(dnorm) || 1;
      for (m = 0; m < NMEL; m++) full[NMEL + m] = full[NMEL + m] / dnorm * DELTA_WEIGHT;
      out.push(full);
    }
    return out;
  }

  /* Full analysis of one recording. Returns null when nothing was said. */
  function analyse(samples, sampleRate) {
    var x = resample(samples, sampleRate);
    var ep = endpoint(x);
    if (!ep) return null;
    var clipped = x.subarray(ep.start, ep.end);
    var frames = normalise(logMel(clipped));
    if (frames.length < 5) return null;
    return {
      frames: frames,
      durationMs: ep.durationMs,
      voicedFrames: ep.voicedFrames,
      snrDb: ep.snrDb
    };
  }

  /* ---- DTW --------------------------------------------------------------- */

  function cosDist(a, b) {
    var dot = 0, na = 0, nb = 0;
    for (var i = 0; i < DIM; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    var denom = Math.sqrt(na * nb);
    if (!denom) return 1;
    var cos = dot / denom;
    if (cos > 1) cos = 1; else if (cos < -1) cos = -1;
    return 1 - cos;               /* 0 = identical, 2 = opposite */
  }

  /* Normalised DTW cost with a Sakoe-Chiba band, so a long ramble cannot be
   * stretched onto a short word. */
  function dtwCost(A, B) {
    var n = A.length, m = B.length;
    if (!n || !m) return 2;
    var band = Math.max(12, Math.ceil(Math.max(n, m) * 0.35));
    var INF = 1e9;
    var prev = new Float64Array(m + 1);
    var cur = new Float64Array(m + 1);
    var prevLen = new Float64Array(m + 1);
    var curLen = new Float64Array(m + 1);
    var j;
    for (j = 0; j <= m; j++) { prev[j] = INF; prevLen[j] = 0; }
    prev[0] = 0;
    for (var i = 1; i <= n; i++) {
      var centre = Math.round(i * m / n);
      var lo = Math.max(1, centre - band), hi = Math.min(m, centre + band);
      for (j = 0; j <= m; j++) { cur[j] = INF; curLen[j] = 0; }
      for (j = lo; j <= hi; j++) {
        var d = cosDist(A[i - 1], B[j - 1]);
        var best = prev[j - 1], bestLen = prevLen[j - 1];      /* diagonal */
        if (prev[j] < best) { best = prev[j]; bestLen = prevLen[j]; }   /* up */
        if (cur[j - 1] < best) { best = cur[j - 1]; bestLen = curLen[j - 1]; } /* left */
        if (best >= INF) { cur[j] = INF; curLen[j] = 0; continue; }
        cur[j] = best + d;
        curLen[j] = bestLen + 1;
      }
      var t = prev; prev = cur; cur = t;
      t = prevLen; prevLen = curLen; curLen = t;
    }
    if (prev[m] >= INF || !prevLen[m]) return 2;
    return prev[m] / prevLen[m];
  }

  function reversed(frames) {
    var out = [];
    for (var i = frames.length - 1; i >= 0; i--) out.push(frames[i]);
    return out;
  }

  /* ---- the verdict -------------------------------------------------------- */

  var SENSITIVITY = { forgiving: 0.28, normal: 0.42, strict: 0.58 };

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  /* How well does this attempt match the reference, relative to how well it
   * matches recordings of *other* words in the same language? Absolute DTW
   * costs drift with the room, the microphone and how she happens to sound
   * today; the gap between the right word and the wrong ones does not.
   * This is the same idea as cohort normalisation in speaker verification. */
  function cohortScore(attempt, targetCost, cohort) {
    if (!cohort || cohort.length < 2) return null;
    var costs = [];
    for (var i = 0; i < cohort.length; i++) {
      if (!cohort[i] || !cohort[i].frames || cohort[i].frames.length < 5) continue;
      costs.push(dtwCost(attempt.frames, cohort[i].frames));
    }
    if (costs.length < 2) return null;
    var mean = 0, j;
    for (j = 0; j < costs.length; j++) mean += costs[j];
    mean /= costs.length;
    var varSum = 0;
    for (j = 0; j < costs.length; j++) varSum += (costs[j] - mean) * (costs[j] - mean);
    var sd = Math.sqrt(varSum / costs.length);
    var best = costs[0];
    for (j = 1; j < costs.length; j++) if (costs[j] < best) best = costs[j];
    return {
      n: costs.length,
      z: (mean - targetCost) / Math.max(sd, 0.015),
      /* did the right word actually win against every impostor? */
      won: targetCost <= best,
      gap: best - targetCost,
      mean: mean
    };
  }

  /* attempt / reference: results of analyse(). reference may be null.
   * cohort: analysed recordings of other words in the same language.
   * expected: { syl: n }, used when there is no reference to compare against.
   * opts: { sensitivity: 'forgiving'|'normal'|'strict' } */
  function judge(attempt, reference, cohort, expected, opts) {
    var sensitivity = (opts && opts.sensitivity) || 'normal';
    var bar = SENSITIVITY[sensitivity] !== undefined ? SENSITIVITY[sensitivity] : SENSITIVITY.normal;

    if (!attempt) {
      return { spoke: false, correct: false, confidence: 0, reason: 'silence' };
    }

    if (reference && reference.frames && reference.frames.length >= 5) {
      var cost = dtwCost(attempt.frames, reference.frames);
      var costRev = dtwCost(attempt.frames, reversed(reference.frames));
      var raw = 1 - cost / 2;                       /* 0..1, higher is closer */
      var margin = raw - (1 - costRev / 2);         /* beats the word played backwards */

      /* Length agreement: a one syllable word answered with a four second
       * ramble is not the word, however well the spectra line up. */
      var lenRatio = attempt.durationMs / Math.max(120, reference.durationMs);
      var lenScore = lenRatio >= 0.45 && lenRatio <= 2.2 ? 1 :
        clamp01(1 - (lenRatio < 0.45 ? (0.45 - lenRatio) * 2.5 : (lenRatio - 2.2) * 0.7));

      var coh = cohortScore(attempt, cost, cohort);
      var confidence, detail = { raw: raw, margin: margin, lenRatio: lenRatio, cost: cost };

      if (coh) {
        detail.z = coh.z;
        detail.won = coh.won;
        detail.gap = coh.gap;
        confidence = clamp01(
          0.60 * clamp01((coh.z - 0.2) / 1.5) +
          0.20 * clamp01(margin / 0.09) +
          0.20 * lenScore
        );
        /* If one of the *other* recorded words matched her better than the one
         * she was asked for, she said a different word. That is a far sharper
         * signal than any of the sliding scales above, so it pulls the answer
         * down - gently when the word she was asked for lost by a hair, hard
         * when it was not close. With only a couple of other words on file,
         * losing means less, so it counts for half. */
        var lostBy = clamp01(-coh.gap / 0.035) * (coh.n >= 3 ? 1 : 0.5);
        confidence = confidence * (1 - 0.8 * lostBy);
      } else {
        /* Only this one word is recorded: fall back on absolute closeness. */
        confidence = clamp01(
          0.45 * clamp01((raw - 0.55) / 0.35) +
          0.30 * clamp01(margin / 0.09) +
          0.25 * lenScore
        );
      }
      /* With a cohort to compare against, right and wrong answers separate
       * cleanly and the chosen bar means something. With a single recording
       * and nothing to weigh it against, the number is much vaguer - so lean
       * towards yes rather than telling her she got it wrong on thin evidence. */
      var effectiveBar = coh ? bar : bar * 0.65;
      return {
        spoke: true,
        correct: confidence >= effectiveBar,
        confidence: confidence,
        reason: coh ? 'compared' : 'compared-absolute',
        detail: detail
      };
    }

    /* No recording of this word: judge on whether she produced something of
     * roughly the right length and effort. Deliberately forgiving - with
     * nothing to compare against, a wrong "no" costs far more than a wrong
     * "yes" for a three year old. */
    var syl = (expected && expected.syl) || 2;
    var expectMs = 240 * syl + 230;
    var ratio = attempt.durationMs / expectMs;
    var shape = ratio >= 0.4 && ratio <= 2.2 ? 1 :
      clamp01(1 - (ratio < 0.4 ? (0.4 - ratio) * 2 : (ratio - 2.2) * 0.5));
    var effort = clamp01((attempt.voicedFrames - 5) / 18);
    var conf = shape * (0.60 + 0.25 * effort + 0.15 * clamp01(attempt.snrDb / 22));
    return {
      spoke: true,
      correct: conf >= Math.min(bar, 0.42),
      confidence: clamp01(conf),
      reason: 'no-reference',
      detail: { ratio: ratio, shape: shape }
    };
  }

  root.Alina = root.Alina || {};
  root.Alina.Scoring = {
    SR: SR,
    analyse: analyse,
    judge: judge,
    dtwCost: dtwCost,
    cohortScore: cohortScore,
    resample: resample,
    endpoint: endpoint,
    logMel: logMel,
    normalise: normalise,
    sensitivities: SENSITIVITY
  };
})(this);
