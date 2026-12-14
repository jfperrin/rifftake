import assert from 'node:assert/strict'
import test from 'node:test'
import { toTab, type Note } from '../src/fingering.ts'

const note = (midi: number, time = 0, duration = 0.125, velocity = 1): Note =>
  ({ time, duration, midi, velocity })
const chord = (...pitches: number[]) => pitches.map(midi => note(midi))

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
