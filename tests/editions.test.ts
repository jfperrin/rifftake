import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewedParts } from '../src/editions.ts'
import type { Note } from '../src/fingering.ts'
import { riffTakeLink } from '../src/music.ts'

const video = '9eJQbbrlq84'
const duration = 330.083
const note = (time: number, midi: number, detail: Partial<Note> = {}): Note =>
  ({ time, midi, duration: .14, velocity: .7, ...detail })
const bend = { technique: 'bend', targetMidi: 57 } as const
const source = [note(114.486, 82), note(232.382, 54, bend), note(232.478, 57), note(234.591, 64),
  note(234.858, 63, { technique: 'pull' }), note(264.589, 54, bend), note(264.673, 57)]
const lead = source.filter(n => n.midi !== 82 && n.midi !== 57)

test('a shared review is specific to the recording and known attacks', () => {
  const link = 'http://127.0.0.1:5173/?v=' + video + '&relecture=1&cases=video'
  assert.equal(riffTakeLink(link, 'http://localhost:5173')?.params.get('relecture'), '1')
  assert.equal(reviewedParts('abcdefghijk', duration, source, lead), undefined)
  assert.equal(reviewedParts(video, duration + 2, source, lead), undefined)
  assert.equal(reviewedParts(video, duration, source.slice(1), lead), undefined)
  assert.equal(reviewedParts(video, duration, source.slice(0, -1), lead), undefined)
})

test('the reviewed performance restores slide landings in the solo without changing the source', () => {
  const original = structuredClone(source)
  const parts = reviewedParts(video, duration, source, lead)!
  for (const list of [parts.notes, parts.melody]) {
    assert.equal(list.length, 6)
    assert.deepEqual(list.filter(n => n.technique).map(n => [n.technique, n.fromTime, n.time]), [
      ['slide', 232.382, 232.478], ['slide', 234.591, 234.858], ['slide', 264.589, 264.673],
    ])
    assert.ok(list.every(n => n.targetMidi === undefined && n.duration > 0))
  }
  assert.equal(parts.melody[1].time + parts.melody[1].duration, lead[0].time + lead[0].duration)
  assert.deepEqual(source, original)
  assert.equal(lead.length, 4)
})
