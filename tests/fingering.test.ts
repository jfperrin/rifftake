import assert from 'node:assert/strict'
import test from 'node:test'
import { toTab, type Note, type Position } from '../src/fingering.ts'

const note = (midi: number, time = 0, duration = 0.125, velocity = 1): Note =>
  ({ time, duration, midi, velocity })
const chord = (...pitches: number[]) => pitches.map(midi => note(midi))
const frame = (time: number, fret: number, string: number, confidence = .95): Position =>
  ({ time, confidence, points: [[fret, string, .95]] })

test('one frame cannot outweigh consistent observations on the same attack', () => {
  const outlier = frame(2.01, 10, 0)
  // Several fingertips in one image do not count as independent observations.
  outlier.points.push([9.9, .1, 1], [10.1, .2, 1])
  const images = [outlier, frame(1.84, 15, 1), frame(1.67, 14.8, 1.2)]
  const copy = structuredClone(images)
  const [placed] = toTab([note(74, 2)], undefined, 0, images)
  assert.deepEqual([placed.string, placed.fret, placed.estimate], [1, 15, 'image'])
  assert.deepEqual(images, copy)
})

test('a later view can anchor a sustained pitch, without borrowing from the next attack', () => {
  const images = [frame(1.3, 19.2, 2), frame(1.46, 18.8, 2.1), frame(1.62, 19, 2)]
  const [held] = toTab([note(74, 1, .8)], undefined, 0, images)
  assert.deepEqual([held.string, held.fret, held.estimate], [2, 19, 'image'])
  const [short] = toTab([note(74, 1, .1)], undefined, 0, images)
  assert.deepEqual([short.fret, short.estimate], [10, 'audio'])
  const [before] = toTab([note(74, 1, .8), note(75, 1.2, .5)], undefined, 0, images)
  assert.equal(before.estimate, 'audio')
})

test('a real shift beats a stale anchor and the hand position expires at three seconds', () => {
  const images = [frame(.2, 10, 0), frame(.36, 10, 0), frame(.52, 10, 0),
    frame(1.1, 15, 1), frame(1.26, 15, 1), frame(1.5, 23, 0)]
  const result = toTab([note(74, 1, .4), note(74, 2), note(74, 4.26)], undefined, 0, images)
  assert.deepEqual(result.map(n => [n.fret, n.estimate]), [[15, 'image'], [15, 'memory'], [10, 'audio']])
})

test('a bent string can cross its neighbours while its fret stays at the base pitch', () => {
  const bend: Note = { ...note(74, 1, 1), technique: 'bend', targetMidi: 76, bendEndTime: 1.4 }
  const images = [frame(1.24, 15, 3.2), frame(1.41, 15, 3.4), frame(1.58, 15, 3.1)]
  const [placed] = toTab([bend], undefined, 2, images)
  assert.deepEqual(placed, { ...bend, fret: 13, string: 1, estimate: 'image' })
  assert.equal(toTab([note(74, 1, 1)], undefined, 2, images)[0].estimate, 'audio')
})

test('a repeated solo bend can stay in the position of the next phrase without an image', () => {
  const phrase: Note[] = [note(71, 0, .3),
    { ...note(71, .3, .45), technique: 'bend', targetMidi: 73 },
    { ...note(76, 3.2, .4), technique: 'bend', targetMidi: 78 }, note(78, 3.7)]
  const unseen = [frame(0, 21, 0)]
  const placed = toTab(phrase, undefined, 0, unseen)
  assert.deepEqual(placed.map(n => [n.string, n.fret]), [[1, 12], [1, 12], [0, 12], [0, 14]])
  assert.ok(placed.every(n => n.estimate === 'audio'))
  const visible = toTab(phrase, undefined, 0, [frame(0, 7, 0), frame(.3, 7, 0)])
  assert.deepEqual(visible.slice(0, 2).map(n => [n.string, n.fret]), [[0, 7], [0, 7]])
  const separate = toTab(phrase.map(n => n.time > 2 ? { ...n, time: n.time + 4 } : n))
  assert.equal(separate[0].fret, 7)
})

test('invalid, weak, incompatible and open-string observations do not imply visual support', () => {
  const ambiguous = frame(0, 10, 0)
  ambiguous.points.push([15, 1, .95])
  for (const image of [frame(0, 21, 0), frame(0, 15, 1, .02), frame(0, NaN, 1),
    frame(0, 15, 5), ambiguous, { time: 0, confidence: 1, points: [] }]) {
    const [placed] = toTab([note(74)], undefined, 0, [image])
    assert.deepEqual([placed.string, placed.fret, placed.estimate], [0, 10, 'audio'])
  }
  const result = toTab(chord(40, 74), undefined, 0, [frame(0, 15, 1)])
  assert.deepEqual(result.map(n => [n.fret, n.estimate]), [[15, 'image'], [0, 'audio']])
})

test('open C and barred F use familiar six-string voicings', () => {
  const c = toTab(chord(48, 52, 55, 60, 64))
  assert.deepEqual(c.map(n => [n.string, n.fret]), [[0, 0], [1, 1], [2, 0], [3, 2], [4, 3]])
  const f = toTab(chord(41, 48, 53, 57, 60, 65))
  assert.deepEqual(f.map(n => n.fret), [1, 1, 2, 3, 3, 1])
})

test('nearby onsets form one chord, duplicate pitches merge, original notes stay intact', () => {
  const notes = [note(59, 1.03), note(64, 1.1), note(64, 1), note(59, 1.02, 0.3, 0.2)]
  const original = structuredClone(notes)
  const result = toTab(notes)
  assert.deepEqual(notes, original)
  assert.deepEqual(result.map(n => [n.time, n.midi]), [[1, 64], [1, 59], [1.1, 64]])
  assert.equal(result[1].velocity, 1)
  assert.ok(Math.abs(result[1].duration - 0.32) < 1e-8)
})

test('Drop D and capo use relative fret numbers within the physical fretboard', () => {
  const dropD = [64, 59, 55, 50, 45, 38]
  const open = toTab(chord(38, 45, 50, 55, 59, 64), dropD)
  assert.equal(open.length, 6)
  assert.ok(open.every(n => n.fret === 0))
  const capo = toTab([note(39), note(40, 1), note(88, 2), note(89, 3)], dropD, 2)
  assert.deepEqual(capo.map(n => [n.midi, n.string, n.fret]), [[40, 5, 0], [88, 0, 22]])
})

test('avoids a long slide by anticipating the next note', () => {
  const result = toTab([note(67), note(74, 0.2), note(67, 0.4)])
  assert.deepEqual(result.map(n => [n.string, n.fret]), [[1, 8], [0, 10], [1, 8]])
  assert.equal(toTab([note(67), note(74, 3)])[0].fret, 3)
})

test('places a detected slide and legato chain on one string, retaining their departure notes', () => {
  const phrase: Note[] = [note(67),
    { ...note(74, .2), technique: 'slide', fromMidi: 67, fromTime: 0, confidence: .9 },
    { ...note(72, .4), technique: 'pull', fromMidi: 74, fromTime: .2 },
    { ...note(75, .6), technique: 'hammer', fromMidi: 72, fromTime: .4 }]
  const result = toTab(phrase)
  assert.equal(new Set(result.map(n => n.string)).size, 1)
  assert.deepEqual(result.map(({ fret, string, ...event }) => event), phrase)
  assert.ok(result[0].fret > 0)
})

test('a slide needs fretted endpoints, and a bend prefers a fretted string', () => {
  const slide = toTab([note(64), { ...note(66, .2), technique: 'slide', fromMidi: 64, fromTime: 0 }])
  assert.equal(slide[1].technique, 'slide')
  assert.ok(slide.every(n => n.fret > 0))
  const [bend] = toTab([{ ...note(64), technique: 'bend', targetMidi: 66 }])
  assert.ok(bend.fret > 0)
  assert.equal(bend.targetMidi, 66)
  const [duplicate] = toTab([note(64, 0, .3), { ...note(64, .02, .1, .6), technique: 'bend', targetMidi: 66 }])
  assert.equal(duplicate.technique, 'bend')
  assert.equal(duplicate.time, 0)
  assert.equal(duplicate.velocity, 1)
  assert.equal(duplicate.duration, .3)
})

test('drops impossible articulation markers without dropping their attacks', () => {
  const phrase: Note[] = [
    { ...note(40), technique: 'bend', targetMidi: 42, confidence: .7,
      bendStartTime: .01, bendEndTime: .1, releaseStartTime: .11, releaseEndTime: .12 },
    { ...note(42, .2), technique: 'slide', fromMidi: 40, fromTime: 0, confidence: .8 },
    { ...note(44, .4), technique: 'pull', fromMidi: 42, fromTime: .2 },
    { ...note(46, .6), technique: 'hammer', fromMidi: 43, fromTime: .5 }]
  const original = structuredClone(phrase)
  const result = toTab(phrase)
  assert.deepEqual(result.map(({ fret, string, ...event }) => event), phrase.map(n => note(n.midi, n.time)))
  assert.deepEqual(phrase, original)
})

test('link times follow grouped onsets and allow pull-offs to open strings', () => {
  const result = toTab([note(64), note(42, .02),
    { ...note(40, .2), technique: 'pull', fromTime: .02, fromMidi: 42 }])
  assert.equal(result[2].fromTime, 0)
  assert.equal(result[2].fret, 0)
  assert.equal(result[2].technique, 'pull')
})

test('truncates a note when its string is reused and keeps independent open strings ringing', () => {
  const result = toTab([note(40, 0, 2), note(64, 0, 2), note(42, 0.5), note(64, 1)])
  assert.deepEqual(result.map(n => [n.midi, n.duration]), [[64, 1], [40, 0.5], [42, 0.125], [64, 0.125]])
})

test('prefers the stronger note when both can only be played on the lowest string', () => {
  const result = toTab([note(40, 0, 1, 0.1), note(43, 0, 1, 0.95)])
  assert.deepEqual(result.map(n => n.midi), [43])
})

test('rejects invalid and unreachable notes without shifting other attacks', () => {
  assert.deepEqual(toTab([]), [])
  assert.deepEqual(toTab([note(39), note(89), note(NaN), note(45, -1), note(46, 1, 0)]), [])
  assert.deepEqual(toTab([note(32), note(40, 0.02)]), [{ ...note(40, 0.02), string: 5, fret: 0 }])
})

test('dense long recordings preserve pitch, string exclusivity, order and hand reach', () => {
  const tuning = [64, 59, 55, 50, 45, 40]
  const notes = Array.from({ length: 24000 }, (_, i) =>
    note(40 + (17 * i % 45), Math.floor(i / 8) * 0.2, 0.7, (i % 7 + 1) / 7))
  const result = toTab(notes, tuning)
  assert.ok(result.length >= 3000)
  const end = tuning.map(() => 0)
  let time = -1
  let low = Infinity
  let high = 0
  for (const n of result) {
    assert.ok(n.time >= time && n.duration > 0)
    if (n.time !== time) {
      time = n.time
      low = Infinity
      high = 0
    }
    assert.equal(tuning[n.string] + n.fret, n.midi)
    assert.ok(n.fret >= 0 && n.fret <= 24)
    assert.ok(n.time >= end[n.string] - 1e-8)
    end[n.string] = n.time + n.duration
    if (n.fret) {
      low = Math.min(low, n.fret)
      high = Math.max(high, n.fret)
      assert.ok(high - low <= 4)
    }
  }
})
