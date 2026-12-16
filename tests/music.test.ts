import test from 'node:test'
import assert from 'node:assert/strict'
import { clock, exportText, getBars, layoutBar, riffTakeLink, tunings, youtubeId } from '../src/music.ts'
import type { TabNote } from '../src/fingering.ts'

const note = (time: number, string = 0, fret = 12): TabNote => ({
  time, string, fret, duration: .3, velocity: .8, midi: tunings[0].midi[string] + fret,
})

test('links, shares, embeds and Shorts all refer to a single YouTube video', () => {
  const id = 'MQPW9yAhIjc'
  for (const url of [
    ' youtube.com/watch?v=' + id + '&t=26 ',
    'https://youtu.be/' + id + '?si=test',
    'https://www.youtube.com/shorts/' + id,
    'https://www.youtube-nocookie.com/embed/' + id,
    'https://m.youtube.com/watch?list=foo&v=' + id, id,
  ]) assert.equal(youtubeId(url), id)
  for (const url of [
    'https://music.example.org/?v=' + id, 'https://youtube.com.example.org/watch?v=' + id,
    'https://www.youtube.com/watch?list=foobar', 'https://youtu.be/x',
    'file://youtube.com/watch?v=' + id, 'javascript:alert(1)', '',
  ]) assert.equal(youtubeId(url), null)
})

test('pasting a RiffTake URL imports the same video and the shared playback settings', () => {
  const origin = 'http://localhost:5173'
  const link = 'http://127.0.0.1:5173/?v=yTcsgxU9jsA'
  const shared = riffTakeLink(link + '&t=64.25&piste=bass&extra=ignore&paroles=1', origin)
  assert.equal(shared?.id, 'yTcsgxU9jsA')
  assert.equal(shared?.start, 64.25)
  assert.equal(shared?.params.toString(), 'v=yTcsgxU9jsA&piste=bass&t=64.25&paroles=1')
  assert.equal(riffTakeLink(link, origin)?.start, 0)
  const lan = 'http://studio.local:5173'
  const score = lan + '/?v=yTcsgxU9jsA'
  assert.equal(riffTakeLink(score, lan)?.id, 'yTcsgxU9jsA')
  assert.equal(riffTakeLink(score, origin), undefined)
  assert.equal(riffTakeLink(score, origin, ['studio.local'])?.id, 'yTcsgxU9jsA')
  assert.equal(riffTakeLink(score.replace('5173', '8080'), origin, ['studio.local']), undefined)
  assert.equal(riffTakeLink('https://example.org/?v=yTcsgxU9jsA', origin), undefined)
  assert.equal(riffTakeLink(link + '!', origin), undefined)
  assert.equal(riffTakeLink(link.replace('/?', '/api/jobs?'), origin), undefined)
})

test('bar boundaries, quiet measures, simultaneous notes and final partial measure', () => {
  const bars = getBars([note(0), note(2), note(2, 1, 0), note(6.11)], 6.2, 2)
  assert.deepEqual(bars.map(b => b.length), [1, 2, 0, 1])
  assert.equal(clock(123.4), '02:03')
  assert.equal(clock(0), '00:00')
  const txt = exportText('Riff', bars, tunings[0].midi, 0, 120, 4)
  assert.ok(txt.includes('120 BPM'))
  const strings = txt.split('\n').slice(4, 10)
  assert.equal(new Set(strings.map(s => s.length)).size, 1)
  assert.equal(strings[0].indexOf('12', 20), strings[1].indexOf('0'))
  assert.match(strings[0], /^ e\|/)
})

test('playhead and seek use the same positions, including repeated frets', () => {
  const notes = [note(4), note(4, 3), note(4.06), note(4.15), note(5.96)]
  const { positions, xAt, timeAt } = layoutBar(notes, 4, 2, 254)
  assert.equal(positions.size, 4)
  let last = 0
  for (const [t, x] of positions) {
    assert.ok(x > last && x < 1)
    assert.equal(xAt(t), x)
    last = x
  }
  for (let t = 4; t <= 6; t += 0.01) assert.ok(Math.abs(timeAt(xAt(t)) - t) < .001)
  assert.equal(layoutBar([], 4, 2, 200).timeAt(.5), 5)
})

test('text export keeps chord names aligned with grouped attacks and across bar lines', () => {
  const bars = getBars([note(0), note(1, 0, 7), note(2, 0, 8)], 4, 2)
  const chords = [
    { name: 'F#maj7', time: .02, end: 1 }, { name: 'B', time: 1, end: 2 },
    { name: 'Dm', time: 2, end: 3 },
  ]
  const text = exportText('Chords', bars, tunings[0].midi, 0, 120, 4, chords)
  const [, , , , harmony, first] = text.split('\n')
  assert.equal(harmony.indexOf('F#maj7'), first.indexOf('12'))
  assert.equal(harmony.indexOf('B'), first.indexOf('7'))
  assert.equal(harmony.indexOf('Dm'), first.indexOf('8'))
})
