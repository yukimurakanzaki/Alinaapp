# Alina

A voice-only language app for a three year old who cannot read.

One big picture. She taps it, hears a word, says it back, and the app tells her
whether she got it. English, Spanish, Mandarin and Japanese, the same thirty
objects in all four, on rotation. It runs entirely on the iPad with no network.

There is no text on her screen, no menu, and no score. The only thing she can
do is tap the picture.

## What a round looks like

```
picture  ->  tap  ->  the word plays  ->  a ring appears and it listens
         ->  a bright chime and sparkles, or the word again, quietly
         ->  next picture
```

A miss is never a buzzer or a red cross. The word is simply repeated softly,
and it comes back on its own three or four pictures later. Words she gets come
back on a widening schedule: half a minute, two minutes, six, twenty, an hour,
four hours, a day, three days.

New objects join a few at a time. She starts with six, and a seventh is let in
once the ones in play are settling.

## Getting it onto the iPad

The microphone and offline caching both need HTTPS, so the app has to be
loaded from a real address once. After that it never needs a network again.

1. Publish this folder anywhere that serves HTTPS - GitHub Pages off this repo
   is the easiest (Settings > Pages > deploy from branch).
2. Open the page in Safari on the iPad.
3. Share > **Add to Home Screen**. This matters: an installed home screen app
   keeps its recordings and progress indefinitely, while a plain Safari tab
   has its storage cleared after a week of not being opened.
4. Open it from the home screen icon and allow the microphone when asked.
5. Turn on aeroplane mode and check it still works. It should.

To try it on a laptop first: `npx serve .` then open `http://localhost:3000`
(localhost counts as secure, so the microphone works there too).

## Recording your voices

Tap the **top right corner four times, quickly**. That opens the grown-ups'
panel - it is invisible, gives no feedback until the fourth tap, and is the
only place in the app with words in it.

In there you can record every word in your voice and your wife's, one row per
object, two voices each. Say the word on its own, close to the iPad, with a
beat of quiet either side; the app trims the silence off and keeps the word.
Anything you have not recorded is spoken by the iPad's own voice.

**Recording is worth doing properly, because the recordings do two jobs.**
They are what she hears, and they are also what her answer is measured
against. With a handful of recorded words in a language, the app can compare
her attempt against the right word *and* against the wrong ones, which is what
lets it tell a real answer from a guess. See below.

The panel also has the three settings that matter (how close her answer has to
be, which languages are in rotation, how long she gets to answer) and a
read-out of which words she is finding hard.

## How it decides whether she said it back

This is the part with no easy answer, so it is worth being straight about it.

There is no speech recognition on an iPad that works offline for four
languages, and a cloud recogniser would break the offline requirement (and be
unreliable on a three year old's voice anyway). So the app does not try to
transcribe what she says. It compares the shape of it.

Her answer is resampled to 16 kHz, trimmed to the part where she was actually
talking, and turned into 24-band log-mel frames with the per-band mean
subtracted - which throws away most of the difference between her voice and an
adult's, and keeps the shape of the word. Each frame also carries how the
spectrum is *changing*, so the order of what happens has to match and a steady
vowel cannot pass for a consonant running into one. That is matched against
your recording with dynamic time warping, so saying it slowly still counts.

A single similarity number is not trustworthy on its own: it drifts with the
room, the microphone and how she happens to sound that morning. So the app
also matches her answer against your recordings of *other* words in the same
language, and asks two questions: how far the right word beat the average of
the wrong ones, in standard deviations, and whether it beat all of them. If
one of the other words matched her better, she said a different word - that
pulls the answer down hard, gently when it lost by a hair. This is cohort
normalisation, borrowed from speaker verification, and it is what turns a
vague similarity into a decision.

On the synthetic test set (`node tools/test-scoring.js`) the separation is
clean: right answers score 0.82 to 1.00, wrong ones 0.04 to 0.36, with the bar
at 0.42 sitting in a gap of 0.46.

Where there is **no recording** of a word - it was spoken by the synthesiser -
there is nothing to compare against, and the app falls back to asking whether
she said something of roughly the right length and effort. That is generous on
purpose. Telling a three year old she got it wrong when she did not is worse
than the other way round.

What this means in practice: **record the words, especially in the languages
you care most about.** The more you record, the more the app is actually
listening rather than just noticing that she spoke.

## What is stored, and where

Everything stays on the iPad. Nothing is ever sent anywhere - there is no
server, no analytics and no account.

- **Recordings**: IndexedDB, as trimmed 16-bit WAV, keyed `object:language:voice`.
- **Progress**: IndexedDB, with a localStorage copy in case IndexedDB is
  blocked. Per object and language: times seen, times right, current streak,
  strength, and when it is next due.
- **The app itself**: precached by the service worker on first load.

Roughly 30-60 KB per recorded word, so all 240 recordings (30 objects x 4
languages x 2 voices) come to about 10 MB.

## The thirty objects

dog, cat, ball, apple, banana, car, sun, moon, star, tree, flower, fish, bird,
book, cup, shoe, hat, house, bed, chair, milk, water, egg, bread, hand, eye,
duck, bear, train, boat.

They are drawn as emoji, which means no image files to download and no
licensing to worry about. To use your own photographs instead - a picture of
her actual dog will land better than a generic one - drop them in and swap
`emoji` for an `<img>` in `showNext()` in `js/app.js`; the rest of the app does
not care what the picture is.

## Files

```
index.html          one screen, no text
css/app.css         the picture, the ring, the sparkles
js/words.js         30 objects x 4 languages
js/app.js           the round: tap, say, listen, answer, next
js/audio.js         playback, speech synthesis, chimes, WAV encoding
js/mic.js           the microphone, and deciding when she has finished
js/scoring.js       mel features, DTW, cohort normalisation, the verdict
js/scheduler.js     what comes next, and what is quietly still owed
js/store.js         IndexedDB for recordings and progress
js/parent.js        the hidden grown-ups' panel
sw.js               precaches everything for offline
tools/make-icons.js  regenerates the home screen icons
tools/test-scoring.js checks that the right word beats the wrong ones
```

## Known limits

- **Four languages need four voices.** iOS ships English and Spanish; Mandarin
  and Japanese voices may need adding under Settings > Accessibility > Spoken
  Content > Voices. The grown-ups' panel says which are missing, and a
  language with no voice and no recordings is left out of the rotation rather
  than mispronounced.
- **It hears "a word about this shape", not the word.** It will accept a close
  miss, and with no recording to compare against it will accept most real
  attempts. It is an encouraging listener, not an examiner.
- **It cannot tell her apart from anyone else in the room.** If an older
  sibling answers for her, that counts.
- **Tested against synthetic speech**, not against a three year old. The test
  set is a formant synthesiser standing in for an adult and a child saying six
  words; it proves the right word beats the wrong ones, and nothing about how
  a real toddler sounds at breakfast. The sensitivity setting in the panel is
  there because the right bar is something you will only find by watching her
  use it.
