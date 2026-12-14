import assert from 'node:assert/strict'
import test from 'node:test'
import type { Note } from '../src/fingering.ts'
import { leadNotes, normalizeBends } from '../src/lead.ts'

const note = (midi: number, time: number, duration = 0.2, velocity = 0.65): Note =>
  ({ time, midi, duration, velocity })
const pitches = (notes: Note[]) => leadNotes(notes).map(n => n.midi)

test('follows the moving solo over louder bass and overlapping chord tones', () => {
  const solo = [69, 71, 72, 71, 69, 67, 64].map((midi, i) => note(midi, i * 0.21, 0.22, 0.58))
  const backing = [0, 0.42, 0.84, 1.26].flatMap(time =>
    [40, 47, 52, 59].map((midi, i) => note(midi, time + 0.01 * i, 0.44, 0.74)))
  assert.deepEqual(pitches([...backing, ...solo]), solo.map(n => n.midi))
})

test('rejects short glitches and weaker high harmonics in a mid-register phrase', () => {
  const line = [60, 62, 64, 67].map((midi, i) => note(midi, i * 0.25))
  const overtones = line.map(n => note(n.midi + 12, n.time + 0.01, 0.2, 0.47))
  assert.deepEqual(pitches([...line, ...overtones, note(81, 0.13, 0.015), note(73, 0.61, 0.06, 0.27)]),
    [60, 62, 64, 67])
})

test('keeps bends and fast legato at the detected pitches and times', () => {
  const bend = [72, 73, 74, 73, 72, 69].map((midi, i) => note(midi, i * 0.08, 0.1, i % 2 ? 0.44 : 0.64))
  const result = leadNotes(bend)
  assert.deepEqual(result.map(n => [n.midi, n.time]), bend.map(n => [n.midi, n.time]))
  for (let i = 0; i < result.length - 1; i++) {
    assert.ok(result[i].time + result[i].duration <= result[i + 1].time + 1e-8)
  }
})

test('combines weak retriggers without swallowing a new picked note or a rest', () => {
  const input = [note(71, 0, 0.2, 0.72), note(71, 0.2, 0.15, 0.51),
    note(71, 0.35, 0.15, 0.71), note(71, 0.72, 0.19, 0.55)]
  const result = leadNotes(input)
  assert.deepEqual(result.map(n => n.time), [0, 0.35, 0.72])
  assert.ok(Math.abs(result[0].duration - 0.35) < 1e-8)
  assert.equal(result[1].duration, 0.15)
})

test('retains a bend through semitone steps, without swallowing its release', () => {
  const events: Note[] = [
    { ...note(72, 0, .08), technique: 'bend', targetMidi: 74, bendEndTime: .22, confidence: .86 },
    note(73, .08, .08), note(74, .16, .08), note(73, .24)]
  const original = structuredClone(events)
  const result = normalizeBends(events)
  assert.deepEqual(result, [{ ...events[0], duration: .24 }, events[3]])
  assert.deepEqual(events, original)
})

test('a bend landing used for an independent pull-off remains available', () => {
  const events: Note[] = [
    { ...note(75, 0, .17, .341), technique: 'bend', targetMidi: 79, bendEndTime: .22, confidence: .86 },
    note(79, .17, .32), { ...note(78, .5), technique: 'pull', fromTime: .17, fromMidi: 79, confidence: .76 }]
  assert.deepEqual(normalizeBends(leadNotes(events)), events)
})

test('a simultaneous louder landing keeps the bend fret and the following slide', () => {
  for (const delay of [0, .035]) {
    const events: Note[] = [
      { ...note(71, 0, .07, .476), technique: 'bend', targetMidi: 72, bendEndTime: .113, confidence: .87 },
      note(72, delay, .302, .71),
      { ...note(70, .221, .127, .504), technique: 'slide', fromTime: delay, fromMidi: 72, confidence: .82 },
    ]
    const original = structuredClone(events)
    const result = normalizeBends(leadNotes(events))
    assert.deepEqual(result.map(n => [n.midi, n.time, n.technique]), [[71, 0, 'bend'], [70, .221, 'slide']])
    assert.equal(result[0].targetMidi, 72)
    assert.equal(result[0].duration, .221)
    assert.equal(result[1].fromMidi, 71)
    assert.equal(result[1].fromTime, 0)
    assert.deepEqual(events, original)
  }
})

test('a short acoustic slide departure beats an intermediate fret, without adding the backing part', () => {
  const events: Note[] = [
    note(62, 0, .093, .388), note(60, .116, .105, .462),
    { ...note(58, .186, .186, .597), technique: 'slide', fromTime: 0, fromMidi: 62, confidence: .84 },
    { ...note(60, .418, .151, .557), technique: 'bend', targetMidi: 61, bendEndTime: .683, confidence: .89 },
    note(57, .476, .186, .53), note(61, .604, .197, .537),
    { ...note(46, .624, .13, .6), technique: 'bend', targetMidi: 48, bendEndTime: .86, confidence: .88 },
    note(48, .655, .21, .71),
  ]
  const result = normalizeBends(leadNotes(events))
  assert.deepEqual(result.map(n => n.midi), [62, 58, 60])
  assert.equal(result[0].duration, .186)
  assert.equal(result[2].technique, 'bend')
})

test('sustains to a measured peak and keeps the next re-attack at the unbent pitch', () => {
  const events: Note[] = [
    { ...note(72, 0, .14), technique: 'bend', targetMidi: 74, bendEndTime: .35, confidence: .91 },
    note(73, .13, .1),
    { ...note(72, .5, .18), technique: 'bend', targetMidi: 73, bendEndTime: .59, confidence: .87 },
    note(72, .66, .18, .53), note(70, .85),
  ]
  const result = normalizeBends(leadNotes(events))
  assert.deepEqual(result.map(n => n.time), [0, .5, .66, .85])
  assert.equal(result[0].duration, .35)
})

test('a rapid pull and a new bend after the measured peak are independent gestures', () => {
  const bend: Note = { ...note(72, 0, .1), technique: 'bend', targetMidi: 74, bendEndTime: .2, confidence: .87 }
  const pull: Note = { ...note(72, .235), technique: 'pull', fromTime: .1, fromMidi: 74, confidence: .8 }
  const events = [bend, note(74, .1, .135), pull]
  assert.deepEqual(normalizeBends(events), events)
  const second = { ...bend, time: .23, midi: 74, targetMidi: 76, bendEndTime: .38, duration: .3 }
  assert.deepEqual(normalizeBends([bend, second]), [{ ...bend, duration: .2 }, second])
})

test('a filtered backing attack does not truncate the measured release', () => {
  const bend: Note = { ...note(70, 0, .116, .531), technique: 'bend', targetMidi: 72,
    bendStartTime: .05, bendEndTime: .199, releaseStartTime: .259, releaseEndTime: .349, confidence: .84 }
  const resolved = normalizeBends(leadNotes([bend, note(55, .058, .151, .421)]))
  assert.deepEqual(resolved, [{ ...bend, duration: .349 }])
  const next = note(74, .32)
  assert.deepEqual(normalizeBends([bend, next]), [{ ...bend, duration: .32 }, next])
})

test('merging repeated pitches preserves links and articulated attacks', () => {
  const events: Note[] = [note(71, 0), note(71, .2, .15, .51),
    { ...note(69, .35), technique: 'pull', fromTime: .2, fromMidi: 71 },
    { ...note(69, .55, .2, .5), technique: 'bend', targetMidi: 71, bendEndTime: .7 }]
  const result = leadNotes(events)
  assert.deepEqual(result.map(n => n.time), [0, .35, .55])
  assert.equal(result[1].fromTime, 0)
  assert.equal(result[2].technique, 'bend')
})

test('keeps a slide between its two endpoints through short intermediate detections', () => {
  const events: Note[] = [note(74, 0, .8), note(72, .8, .1),
    { ...note(69, .9), technique: 'slide', fromTime: 0, fromMidi: 74 }]
  assert.deepEqual(leadNotes(events), [{ ...events[0], duration: .9 }, events[2]])
})

test('rest resets the register and does not create notes in silent sections', () => {
  const low = [57, 55, 53, 52].map((midi, i) => note(midi, 6 + i * 0.18))
  const high = [81, 83, 84].map((midi, i) => note(midi, i * 0.13))
  const source = [...low, note(40, 3.1, 0.4, 0.79), ...high].reverse()
  const original = structuredClone(source)
  assert.deepEqual(pitches(source), [...high, ...low].map(n => n.midi))
  assert.deepEqual(source, original)
})

test('does not interrupt a sustained melody with a lower off-beat chord', () => {
  const result = leadNotes([note(72, 0, 1.2, 0.8), note(45, 0.3), note(57, 0.34), note(60, 0.37),
    note(43, 0.65), note(55, 0.68), note(59, 0.71), note(74, 1.25)])
  assert.deepEqual(result.map(n => n.midi), [72, 74])
  assert.equal(result[0].duration, 1.2)
})

test('empty and low-confidence inputs stay empty', () => {
  assert.deepEqual(leadNotes([]), [])
  assert.deepEqual(leadNotes([note(64, 0, 0.06, 0.35), note(57, 1, 0.5, 0.25),
    note(76, 8, 0.2, 0.41), note(65, NaN), note(64, 10, Infinity)]), [])
})

test('preserves long-track timestamps and emits only pitches actually detected at each attack', () => {
  const source = Array.from({ length: 2400 }, (_, i) =>
    [note(62 + i % 5, i * 0.2), note(47, i * 0.2 + 0.02), note(59, i * 0.2 + 0.04, 0.08, 0.41)])
    .flat()
  const result = leadNotes(source)
  assert.equal(result.length, 2400)
  for (let i = 0; i < result.length; i++) {
    assert.equal(result[i].time, source[3 * i].time)
    assert.equal(result[i].midi, source[3 * i].midi)
    assert.ok(result[i].duration > 0)
  }
})
