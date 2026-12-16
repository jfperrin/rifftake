import test from 'node:test'
import assert from 'node:assert/strict'
import { toTab, type Note, type Position, type TabNote } from '../src/fingering.ts'
import { fillMissing, tabPositions } from '../src/guide.ts'
import { exportText, fretText, tunings } from '../src/music.ts'
import { notation } from '../src/notation.ts'
import { onlyPassages, parseTime, suggestPassages } from '../src/passages.ts'

const note = (time: number, midi = 74): Note => ({ time, midi, duration: .3, velocity: .8 })
const fret = (time: number, position: number): TabNote => ({ ...note(time, 59 + position), string: 1, fret: position })
const { midi } = tunings[0]

test('a moving hand distinguishes alternating sixths at fret five from two open strings', () => {
  const phrase = [note(0, 55), note(.19, 64), note(.51, 55), note(.67, 64), note(1.2, 62)]
  const frames: Position[] = [.04, .13, .23, .54, .71].map(time => ({
    time, confidence: .84, points: [[5.1, 3.2, .95], [4.9, .8, .97]],
  }))
  frames.push({ time: 1.21, confidence: .8, points: [[3.1, 1, .95]] })
  const guided = toTab(phrase, midi, 0, frames)
  assert.deepEqual(guided.map(n => [n.string, n.fret]), [[3, 5], [1, 5], [3, 5], [1, 5], [1, 3]])
  assert.deepEqual(guided.map(n => n.midi), phrase.map(n => n.midi))
  assert.deepEqual(toTab(phrase).map(n => n.fret), [0, 0, 0, 0, 3])
})

test('a visual reference disambiguates equivalent pitches and fades after an occlusion', () => {
  const guide: Position[] = [{ time: 12, confidence: .96, points: [[14.8, 1.1, .95]] }]
  const placed = toTab([note(12.04), note(13.2), note(18)], midi, 0, guide)
  assert.deepEqual(placed.map(n => [n.fret, n.string, n.estimate]), [[15, 1, 'image'], [15, 1, 'memory'], [10, 0, 'audio']])
  assert.ok(placed.every(n => n.fret + midi[n.string] === n.midi))
  assert.equal(toTab([note(11)], midi, 0, guide)[0].estimate, 'audio')
  assert.equal(toTab([note(12.1)], midi, 2, guide)[0].fret, 13)
})

test('only fill missing screens, without doubling an attack or extending into the credits', () => {
  const tab = [{ ...fret(1, 15), duration: 5 }, fret(8, 15)]
  const audio = [note(.5), note(3), note(6.6), note(8), note(9)]
  const result = fillMissing(tab, audio, midi, 0)
  assert.deepEqual(result.map(n => n.time), [1, 6.6, 8])
  assert.equal(result[1].fret, 15)
  assert.equal(result[1].estimate, 'memory')
  assert.equal(result[0], tab[0])
  assert.equal(result[2], tab[1])
  assert.equal(tabPositions([result[1], fret(3, 0)], 0).length, 0)
})

test('link audio arrivals and printed departures, including across bar boundaries', () => {
  const start: TabNote = { ...fret(0, 7), technique: 'hammer', label: '7h', targetMidi: 68 }
  const end = fret(.3, 9)
  const slide: TabNote = { ...fret(.6, 5), technique: 'slide', fromTime: .3, fromMidi: 68 }
  const bend: TabNote = { ...fret(.9, 8), technique: 'bend', targetMidi: 69 }
  const notes = [start, end, slide, bend]
  const marks = notation(notes.map((note, i) => ({ note, x: i * 50, font: 16 })))
  assert.equal(marks.get(start)?.kind, 'hammer')
  assert.ok(marks.get(start)!.right > 30)
  assert.equal(marks.get(slide)?.down, true)
  assert.ok(marks.get(slide)!.left < -30)
  assert.equal(marks.get(bend)?.amount, 'full')
  assert.equal(fretText({ ...end, muted: true }), 'x')
  const rows = exportText('Riff', [notes], midi, 0, 120, 4).split('\n').slice(4, 10)
  assert.equal(new Set(rows.map(s => s.length)).size, 1)
  assert.ok(rows[1].includes('7h') && rows[1].includes('\\5') && rows[1].includes('8b'))
})

test('measured half bend with release stays on its initial fret in the score and export', () => {
  const bend: TabNote = { ...fret(.1, 13), technique: 'bend', confidence: .82, targetMidi: 73,
    bendStartTime: .16, bendEndTime: .24, releaseStartTime: .29, releaseEndTime: .38 }
  const mark = notation([{ note: bend, x: 25, font: 16 }]).get(bend)
  assert.equal(mark?.amount, '½')
  assert.equal(mark?.release, true)
  assert.equal(fretText(bend), '13b14r13')
  const rows = exportText('Riff', [[bend]], midi, 0, 120, 4).split('\n').slice(4, 10)
  assert.ok(rows[1].includes('13b14r13'))
  assert.equal(new Set(rows.map(s => s.length)).size, 1)
})

test('solo windows clip held notes and suppress all attacks outside the selected intervals', () => {
  const times = [120, 133, 164.4, 164.5, 200, 277, 520, 525]
  const selected = onlyPassages(times.map(t => note(t)), [{ start: 133, end: 164.5 }, { start: 276.5, end: 525 }])
  assert.deepEqual(selected.map(n => n.time), [133, 164.4, 277, 520])
  assert.ok(Math.abs(selected[1].duration - .1) < 1e-6)
  assert.equal(parseTime('02:13,5'), 133.5)
  assert.ok(Number.isNaN(parseTime('1:60')))
})

test('suggest phrases on a new recording, rejecting a repeated accompaniment', () => {
  const phrase = Array.from({ length: 10 }, (_, i) => note(12 + .5 * i, 64 + i % 4))
  const repeated = phrase.map(n => ({ ...n, midi: 60 }))
  assert.deepEqual(suggestPassages(repeated, repeated, 30, [1]), [])
  assert.deepEqual(suggestPassages(phrase, phrase, 30, [1]), [{ start: 11, end: 18 }])
})

test('a solo can start by bending between only two pitches', () => {
  const phrase = [77, 79, 79, 77, 77, 79].map((midi, i) => note(2 + i * .72, midi))
  assert.deepEqual(suggestPassages(phrase, phrase, 20, [1]), [])
  for (const i of [0, 4]) Object.assign(phrase[i], {
    technique: 'bend', confidence: .86, targetMidi: 79, bendEndTime: phrase[i].time + .24,
  })
  assert.deepEqual(suggestPassages(phrase, phrase, 20, [1]), [{ start: 1, end: 6 }])
})
