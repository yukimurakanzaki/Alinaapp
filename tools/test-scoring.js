/* A synthetic check on the part of the app that decides whether she said the
 * word back. Real speech is the only real test, but this at least proves that
 * the right word wins against the wrong ones. Run with:
 *   node tools/test-scoring.js
 */
const vm = require('vm');
const fs = require('fs');
const path = require('path');

/* Deterministic noise, so a run either passes or does not - a flaky test of a
 * signal-processing chain tells you nothing. */
let seed = 0x9e3779b9;
function rand() {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const ctx = { Math, Float32Array, Float64Array, Uint16Array, Array, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'scoring.js'), 'utf8'), ctx);
const S = ctx.Alina.Scoring;
const SR = 16000;

/* A crude formant synthesiser: each segment is
 * [milliseconds, F1, F2, F3, voiced]. Voiced segments are a pulse train
 * shaped by three resonances; unvoiced ones are shaped noise. */
function say(segments, f0, rate, noise) {
  const out = [];
  let phase = 0;
  for (let i = 0; i < SR * 0.25; i++) out.push((rand() * 2 - 1) * noise);
  for (const s of segments) {
    const n = Math.floor(s[0] * rate / 1000 * SR);
    for (let i = 0; i < n; i++) {
      let v = 0;
      if (s[4]) {
        phase += 2 * Math.PI * f0 / SR;
        for (let h = 1; h <= 30; h++) {
          const fh = f0 * h;
          if (fh > 7000) break;
          let g = 0;
          for (const F of [s[1], s[2], s[3]]) g += 1 / (1 + Math.pow((fh - F) / 90, 2));
          v += (1 / h) * g * Math.sin(h * phase);
        }
        v *= 0.05;
      } else {
        v = (rand() * 2 - 1) * 0.35;
      }
      const env = Math.min(1, Math.min(i, n - i) / (0.01 * SR));
      out.push(v * env + (rand() * 2 - 1) * noise);
    }
  }
  for (let i = 0; i < SR * 0.3; i++) out.push((rand() * 2 - 1) * noise);
  return Float32Array.from(out);
}

const WORDS = {
  dog:   [[30, 3000, 0, 0, 0], [260, 570, 900, 2500, 1], [40, 2000, 0, 0, 0]],
  cat:   [[35, 4000, 0, 0, 0], [220, 700, 1500, 2500, 1], [30, 2500, 0, 0, 0]],
  ball:  [[40, 3000, 0, 0, 0], [200, 600, 1100, 2400, 1], [150, 400, 800, 2300, 1]],
  apple: [[180, 650, 1400, 2500, 1], [40, 2200, 0, 0, 0], [200, 450, 1000, 2400, 1]],
  star:  [[60, 4000, 0, 0, 0], [80, 3200, 0, 0, 0], [220, 700, 1300, 2500, 1]],
  fish:  [[90, 3600, 0, 0, 0], [160, 400, 2100, 2700, 1], [120, 3800, 0, 0, 0]]
};

/* grown-up voice: low and steady. child: higher, and never the same speed */
const refs = {};
for (const id of Object.keys(WORDS)) refs[id] = S.analyse(say(WORDS[id], 115, 1.0, 0.002), SR);

function attempt(id, rate) { return S.analyse(say(WORDS[id], 255, rate || 1.15, 0.004), SR); }
function cohort(exclude) {
  return Object.keys(refs).filter(k => k !== exclude).map(k => refs[k]).slice(0, 5);
}

let pass = 0, fail = 0;
const rightScores = [], wrongScores = [];

function check(target, said, rate) {
  const at = attempt(said, rate);
  const v = S.judge(at, refs[target], cohort(target), { syl: 1 }, { sensitivity: 'normal' });
  if (process.env.DIAG) {
    const tc = S.dtwCost(at.frames, refs[target].frames);
    const c = S.cohortScore(at, tc, cohort(target));
    console.log('      diag targetCost=' + tc.toFixed(3) + ' z=' + c.z.toFixed(2) +
      ' won=' + c.won + ' gap=' + c.gap.toFixed(4));
  }
  const expected = target === said;
  const ok = v.correct === expected;
  (expected ? rightScores : wrongScores).push(v.confidence);
  ok ? pass++ : fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  heard "${said}" against "${target}" -> ` +
    `${v.correct ? 'yes' : 'no '} (${v.confidence.toFixed(2)})`);
}

console.log('-- the right word, at different speeds --');
for (const id of Object.keys(WORDS)) check(id, id);
check('dog', 'dog', 0.85);
check('ball', 'ball', 1.45);

console.log('-- a different word --');
check('dog', 'cat'); check('dog', 'fish'); check('ball', 'star');
check('apple', 'dog'); check('cat', 'ball'); check('star', 'apple');
check('fish', 'ball'); check('cat', 'dog');

console.log('-- nothing said at all --');
const quiet = S.analyse(Float32Array.from({ length: SR * 2 }, () => (rand() * 2 - 1) * 0.002), SR);
const verdict = S.judge(quiet, refs.dog, cohort('dog'), { syl: 1 }, {});
if (!verdict.spoke && !verdict.correct) { pass++; console.log('ok    silence is not an answer'); }
else { fail++; console.log('FAIL  silence was treated as an answer'); }

console.log('-- a word with no recording to compare against --');
const noRef = S.judge(attempt('dog'), null, null, { syl: 1 }, {});
const rambled = S.judge(S.analyse(say([[600, 700, 1200, 2500, 1], [500, 400, 2000, 2600, 1],
  [700, 600, 1000, 2400, 1]], 250, 1.3, 0.004), SR), null, null, { syl: 1 }, {});
if (noRef.correct) { pass++; console.log('ok    a real try counts'); }
else { fail++; console.log('FAIL  a real try was rejected'); }
if (!rambled.correct) { pass++; console.log('ok    four seconds of babble does not'); }
else { fail++; console.log('FAIL  babble was accepted'); }

const lowestRight = Math.min.apply(null, rightScores);
const highestWrong = Math.max.apply(null, wrongScores);
console.log('\n-- separation --');
console.log('  right answers scored ' + lowestRight.toFixed(2) + ' to ' +
  Math.max.apply(null, rightScores).toFixed(2));
console.log('  wrong  answers scored ' + Math.min.apply(null, wrongScores).toFixed(2) + ' to ' +
  highestWrong.toFixed(2));
console.log('  the bar sits at 0.42, ' +
  (lowestRight > highestWrong ? 'inside a gap of ' + (lowestRight - highestWrong).toFixed(2)
                              : 'and the two overlap'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
