import assert from 'node:assert/strict'
import test from 'node:test'
import { toTab, type Note } from '../src/fingering.ts'
import { bassTuning, exportText, label } from '../src/music.ts'
import { exportPiano, pianoPage } from '../src/piano.ts'

const tone = (midi: number, time = 0, duration = .3): Note => ({ time, midi, duration, velocity: .8 })

test('bass keeps E1 on the lowest string and exports four strings without a guitar capo', () => {
  const { midi } = bassTuning
  const notes = toTab([tone(27), tone(28, .5), tone(31, 1), tone(43, 1.5), tone(67, 2), tone(68, 3)], midi)
  assert.deepEqual(notes.map(n => n.midi), [28, 31, 43, 67])
  assert.deepEqual(notes.map(n => n.fret + midi[n.string]), [28, 31, 43, 67])
  assert.deepEqual(midi.map(label), ['G', 'D', 'A', 'E'])
  const text = exportText('Basse', [notes], midi, 0, 100, 4)
  assert.doesNotMatch(text, /Capodastre/)
  assert.equal(text.match(/^ [GDAE]\|/gm)?.length, 4)
  assert.match(text, /^ E\|.*0.*3/m)
})

test('piano keeps simultaneous attacks, durations and a continuous note across pages', () => {
  const notes = [tone(60, 3, 2), tone(64, 3, .5), tone(67, 3, .25), tone(72, 8)]
  const { blocks } = pianoPage(notes, 0, 4)
  assert.deepEqual(blocks.map(n => n.left), [.75, .75, .75])
  assert.deepEqual(blocks.map(n => n.width), [.25, .125, .0625])
  assert.equal(blocks[0].row - blocks[2].row, 7)
  assert.equal(blocks[0].continues, true)
  const second = pianoPage(notes, 4, 8)
  assert.equal(second.blocks.length, 1)
  assert.equal(second.blocks[0].held, true)
  assert.equal(second.blocks[0].note.time, 3)
  assert.equal(second.blocks[0].left, 0)
  assert.equal(second.blocks[0].width, .25)
  assert.equal(second.next?.midi, 72)
  assert.match(exportPiano('Essai', notes, 120, 4), /2\t3.000\tDo4\t2.000/)
})

test('piano covers all 88 keys and offers the next attack in a rest', () => {
  const notes = [tone(21, 4), tone(108, 4)]
  const rest = pianoPage(notes, 0, 4)
  assert.equal(rest.blocks.length, 0)
  assert.equal(rest.next?.time, 4)
  const roll = pianoPage(notes, 4, 5)
  assert.equal(roll.keys.length, 88)
  assert.deepEqual(roll.blocks.map(b => b.row), [87, 0])
  assert.equal(pianoPage(notes, 5, 6).next, undefined)
})
