import assert from 'node:assert/strict'
import test from 'node:test'
import type { TabNote } from '../src/fingering.ts'
import { readReview } from '../src/review.ts'

const tuning = [64, 59, 55, 50, 45, 40]
const note = (time = 1, fret = 8, string = 0): TabNote =>
  ({ time, fret, string, midi: tuning[string] + fret, duration: .4, velocity: .8 })
const change = { note: 1, string: 2, fret: 13, gesture: 'bend', semitones: 2, reason: 'Montée d’un ton.' }
const reply = (changes: unknown[]) => JSON.stringify({ reference: 'abc', summary: 'Phrase vérifiée.', changes })
function review(changes: unknown[], bar = [note()], notes = bar, capo = 0) {
  return readReview(reply(changes), 'abc', bar, notes, tuning, capo).changes
}

test('parses a fenced response without trusting timing, MIDI or numbering from the model', () => {
  const bar = [note(1), note(2)]
  const text = '```json\n' + reply([{ ...change, note: 2 }]) + '\n```'
  const { summary, changes: [edit] } = readReview(text, 'abc', bar, bar, tuning, 2)
  assert.equal(summary, 'Phrase vérifiée.')
  assert.equal(edit.before, bar[1])
  assert.equal(edit.reason, change.reason)
  assert.deepEqual([edit.after.string, edit.after.fret, edit.after.time, edit.after.duration, edit.after.velocity,
    edit.after.midi, edit.after.technique, edit.after.targetMidi], [1, 13, 2, .4, .8, 74, 'bend', 76])
  assert.deepEqual(bar, [note(1), note(2)])
})

test('preserves measured bends and returns at a new position, ignores unchanged suggestions', () => {
  const timing = { bendStartTime: 218.384, bendEndTime: 218.463, releaseStartTime: 218.523, releaseEndTime: 218.613 }
  const bar: TabNote[] = [{ ...note(218.326), technique: 'bend', targetMidi: 73, ...timing }]
  const move = { ...change, gesture: 'release', semitones: 1 }
  assert.deepEqual(review([move], bar)[0].after, { ...bar[0], string: 1, fret: 13 })
  assert.deepEqual(review([{ ...move, string: 1, fret: 8 }], bar), [])
  const hold = review([{ ...change, semitones: 1 }], bar)[0].after
  assert.equal(hold.releaseEndTime, undefined)
  assert.equal(hold.bendEndTime, timing.bendEndTime)
  const added = review([move])[0].after
  assert.ok(added.bendEndTime! <= added.releaseStartTime! && added.releaseStartTime! < added.releaseEndTime!)
  assert.ok(added.releaseEndTime! <= added.time + added.duration)
  const plain = review([{ ...move, gesture: 'none', semitones: 0 }], bar)[0].after
  assert.deepEqual(plain, note(218.326, 13, 1))
})

test('validates all edits together and resolves slide direction and legato across the bar line', () => {
  const bar = [note(1.2), note(1.4), note(1.6)]
  const move = { ...change, semitones: 0 }
  const edits = review([
    { ...move, note: 3, fret: 0, gesture: 'pull' },
    { ...move, note: 2, fret: 15, gesture: 'hammer' },
    { ...move, gesture: 'slide' },
  ], bar, [note(1, 17, 1), ...bar])
  assert.deepEqual(edits.map(e => [e.after.fromTime, e.after.fromMidi, e.after.midi]),
    [[1, 76, 72], [1.2, 72, 74], [1.4, 74, 59]])
  const chord = [note(), note(1, 10, 1)]
  assert.throws(() => review([change], chord), /même corde/)
  assert.equal(review([change, { ...change, note: 2, string: 1 }], chord).length, 2)
})

test('refuses impossible gestures and dangling links without changing neighbouring notes', () => {
  const bar = [note(1.2)]
  const move = { ...change, semitones: 0 }
  const from = (fret: number) => [note(1, fret, 1), ...bar]
  assert.throws(() => review([{ ...move, gesture: 'slide' }], bar), /même corde/)
  assert.throws(() => review([{ ...move, gesture: 'slide' }], bar, from(0)), /liaison/)
  assert.throws(() => review([{ ...move, gesture: 'pull' }], bar, from(12)), /liaison/)
  assert.throws(() => review([{ ...move, gesture: 'hammer' }], bar, from(15)), /liaison/)
  assert.throws(() => review([{ ...move, gesture: 'hammer' }], bar, from(8)), /liaison/)
  const next: TabNote = { ...note(1.4, 10), technique: 'hammer', fromTime: 1.2, fromMidi: 72 }
  assert.throws(() => review([change], bar, [...bar, next]), /existante/)
  assert.equal(next.fromMidi, 72)
})

test('rejects malformed, stale or out-of-range responses and never copies arbitrary fields', () => {
  const bar = [note()]
  for (const invalid of ['null', '[]', '{', reply([]).replace('abc', 'xyz'),
    reply([]).replace('Phrase vérifiée.', 'a'.repeat(601)), reply(Array(17).fill(change))]) {
    assert.throws(() => readReview(invalid, 'abc', bar, bar, tuning, 0))
  }
  for (const invalid of [{ note: 0 }, { note: 2 }, { note: '1' }, { fret: 0 }, { fret: 25 }, { fret: -1 },
    { string: 7 }, { string: 0 }, { string: 1.5 }, { gesture: 'vibrato' }, { gesture: 'none' },
    { semitones: 0 }, { semitones: 5 }, { reason: ' ' }, { reason: 'a'.repeat(241) },
    { time: 23 }, { midi: 1 }, { label: 'x' }]) {
    assert.throws(() => review([{ ...change, ...invalid }]))
  }
  assert.throws(() => review([{ ...change, fret: 23 }], bar, bar, 2))
  assert.throws(() => review([change, change]))
  assert.throws(() => review([change], [{ ...note(), muted: true }]))
  assert.throws(() => review([change], bar, [note()]))
  assert.deepEqual(review([]), [])
})
