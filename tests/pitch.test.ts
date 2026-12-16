import test from 'node:test'
import assert from 'node:assert/strict'
import type { TabNote } from '../src/fingering.ts'
import { layoutBar } from '../src/music.ts'
import { pitchAt, pitchName, pitchPage, restrictPitch } from '../src/pitch.ts'

const step = 220 / 22050
const note = (time: number): TabNote => ({
  time, duration: .45, midi: 72, fret: 8, string: 0, velocity: .75,
})

test('pitch comes from the nearest FFT frame, retaining cents and gaps over a long recording', () => {
  const i = 73457
  const values = new Array(i).fill(0).concat(721, 725, 731, 0)
  const pitch = { step, values }
  assert.equal(pitchAt(pitch, (i + .4) * step), 72.1)
  assert.equal(pitchAt(pitch, (i + .6) * step), 72.5)
  assert.equal(pitchName(pitchAt(pitch, (i + 2) * step)!), 'Do♯5')
  for (const t of [-.001, 0, (i + 3) * step, (i + 6) * step]) assert.equal(pitchAt(pitch, t), undefined)
})

test('solo ranges mask the other samples without shifting or altering the source recording', () => {
  const source = { step: .01, values: [712, 714, 715, 718, 717, 721, 724, 726] }
  const solo = restrictPitch(source, [{ start: .015, end: .04 }, { start: .06, end: 3 }])
  assert.deepEqual(solo.values, [0, 0, 715, 718, 0, 0, 724, 726])
  assert.equal(pitchAt(solo, .04), undefined)
  assert.equal(pitchAt(source, .04), 71.7)
})

test('pitch and fret use identical time and seek coordinates on a zoomed page of uneven attacks', () => {
  const columns = [
    { index: 4, ...layoutBar([note(8.02), note(8.04), note(9.95)], 8, 2, 300) },
    { index: 5, ...layoutBar([note(11.9)], 10, 2, 300) },
  ]
  const page = pitchPage({ step, values: [] }, columns, 2, 600, [])
  assert.equal(page.start, 8)
  assert.equal(page.end, 12)
  assert.equal(page.timeAt(-1), 8)
  assert.equal(page.timeAt(601), 12)
  assert.equal(page.timeAt(300), 10)
  assert.deepEqual(page.ticks, [])
  assert.deepEqual(page.paths, ['', ''])
  for (const [i, bar] of columns.entries()) {
    for (const [timestamp, x] of bar.positions) assert.equal(page.xAt(timestamp), (i + x) * 300)
  }
  for (const t of [8, 8.03, 9.91, 10, 10.001, 11.9, 12]) {
    assert.ok(Math.abs(page.timeAt(page.xAt(t)) - t) < 1e-8)
  }
})

test('the curve highlights a measured return across the page boundary and breaks at silence or a pitch jump', () => {
  const bend: TabNote = { ...note(1.9), technique: 'bend', targetMidi: 73, releaseStartTime: 2, releaseEndTime: 2.03 }
  const pitch = { step: .01, values: new Array(200).fill(0).concat(731, 727, 724, 720, 700, 701, 0, 701, 702) }
  const page = pitchPage(pitch, [{ index: 1, ...layoutBar([], 2, 2, 300) }], 2, 300, [bend])
  assert.equal(page.bendAt(2.01, 72.7), bend)
  assert.equal(page.bendAt(2.04, 70), undefined)
  assert.equal(page.bendAt(2.45, 72), undefined)
  assert.ok(page.yAt(73) < page.yAt(72))
  assert.equal(page.paths[1].match(/L/g)?.length, 3)
  assert.equal(page.paths[0].match(/M/g)?.length, 2)
})
