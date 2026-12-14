import assert from 'node:assert/strict'
import test from 'node:test'
import type { Note } from '../src/fingering.ts'
import { leadNotes } from '../src/lead.ts'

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
