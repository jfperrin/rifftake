import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { detectChords } from '../src/chords.ts'
import type { Note, TabNote } from '../src/fingering.ts'

const tone = (midi: number, time = 0, duration = .5, velocity = .8): Note =>
  ({ time, duration, midi, velocity })
const strike = (time: number, ...keys: number[]) => keys.map(midi => tone(midi, time))

test('major and minor guitar shapes ignore octaves, inversions and input order', () => {
  const song = [
    ...strike(0, 45, 52, 57, 61, 64),
    ...strike(1, 47, 54, 59, 63, 66),
    ...strike(2, 52, 55, 60, 67),
    ...strike(3, 50, 57, 62, 66),
    ...strike(4, 50, 57, 62, 65),
  ].reverse()
  const original = structuredClone(song)
  assert.deepEqual(detectChords(song, 120), ['A', 'B', 'C', 'D', 'Dm'].map((name, i) =>
    ({ name, time: i, end: i + .5 })))
  assert.deepEqual(song, original)
})

test('strumming the seventh after the triad produces one symbol at the first attack', () => {
  const notes = [
    ...[55, 59, 62, 65].map((p, i) => tone(p, i * .06)),
    ...[57, 60, 64, 67].map((p, i) => tone(p, 2 + i * .08)),
    ...strike(4, 48, 52, 55, 59), ...strike(5, 50, 53, 60),
  ]
  assert.deepEqual(detectChords(notes, 94).map(n => [n.name, n.time]),
    [['G7', 0], ['Am7', 2], ['Cmaj7', 4], ['Dm7', 5]])
})

test('repeated strums merge, a change cuts a ringing chord, a rest restarts it', () => {
  const notes = [
    ...strike(0, 48, 52, 55),
    ...strike(.25, 48, 52, 55),
    ...strike(.5, 50, 53, 57),
    ...strike(.875, 50, 53, 57),
    ...strike(3, 50, 53, 57),
  ]
  assert.deepEqual(detectChords(notes, 120), [
    { time: 0, end: .5, name: 'C' }, { time: .5, end: 1.375, name: 'Dm' },
    { time: 3, end: 3.5, name: 'Dm' },
  ])
})

test('ringing strings and a detached octave arpeggio are anchored at the first note', () => {
  const picked = [40, 47, 55].map((p, i) => tone(p, .3 * i, 1.5))
  const detached = [48, 52, 55, 60, 55, 52].map((p, i) => tone(p, 4 + .25 * i, .2))
  assert.deepEqual(detectChords([...picked, ...detached], 120).map(n => [n.name, n.time]),
    [['Em', 0], ['C', 4]])
})

test('silence, power chords, noise, muted strings, scales and isolated licks stay unlabelled', () => {
  const muted: TabNote = { ...tone(55), string: 2, fret: 0, muted: true }
  assert.deepEqual(detectChords([], 120), [])
  assert.deepEqual(detectChords([...strike(0, 48, 52), muted], 120), [])
  assert.deepEqual(detectChords([...strike(0, 40, 47, 52), tone(55, 0, .1, .2)], 100), [])
  assert.deepEqual(detectChords([60, 64, 67].map((p, i) => tone(p, i * .25, .2)), 100), [])
  assert.deepEqual(detectChords([60, 62, 64, 65, 67, 69, 71, 72].map((p, i) =>
    tone(p, i * .15, .16)), 90), [])
  assert.deepEqual(detectChords([60, 64, 67, 72].map((p, i) =>
    ({ ...tone(p, i * .25, .2), string: 1 })), 120), [])
  assert.deepEqual(detectChords([tone(NaN), tone(41, -1), tone(59, 0, 0)], NaN), [])
})

test('the demo starts with two rolled major sevenths and leaves its solo run clear', () => {
  const notes = JSON.parse(readFileSync(new URL('../src/demo-notes.json', import.meta.url), 'utf8'))
  const chords = detectChords(notes, 94)
  assert.deepEqual(chords.slice(0, 2).map(n => [n.time, n.name]), [[.41, 'Ebmaj7'], [2.99, 'Dbmaj7']])
  assert.ok(chords.some(n => n.time === 29.6 && n.name === 'E'))
  assert.ok(chords.every(n => n.end <= 24.9 || n.time >= 27.5))
  for (const [i, chord] of chords.entries()) {
    assert.ok(chord.end > chord.time)
    if (i) assert.ok(chords[i - 1].end <= chord.time)
  }
})
