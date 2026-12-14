import assert from 'node:assert/strict'
import test from 'node:test'
import { defaultMix, gain, modified, stems, updateMix, waveformPath } from '../src/mix.ts'

test('all six stems start audible and independently count as modified', () => {
  const initial = defaultMix()
  const expected = new Set(['guitar', 'vocals', 'bass', 'drums', 'piano', 'other'])
  assert.equal(stems.length, expected.size)
  assert.deepEqual(new Set(stems), expected)
  assert.deepEqual(new Set(Object.keys(initial)), expected)
  assert.equal(modified(initial), false)
  for (const id of stems) {
    assert.equal(gain(initial, id), 1)
    for (const action of ['mute', 'solo'] as const) {
      const changed = updateMix(initial, { id, action })
      assert.equal(modified(changed), true)
      assert.equal(modified(updateMix(changed, { id, action })), false)
    }
    const quieter = updateMix(initial, { id, action: 'level', level: 99 })
    assert.equal(modified(quieter), true)
    assert.equal(modified(updateMix(quieter, { id, action: 'level', level: 100 })), false)
  }
  assert.deepEqual(initial, defaultMix())
})

test('multiple solos preserve levels and releasing the last one restores the other channels', () => {
  let mix = updateMix(defaultMix(), { id: 'guitar', action: 'level', level: 42 })
  mix = updateMix(mix, { id: 'vocals', action: 'mute' })
  mix = updateMix(mix, { id: 'guitar', action: 'solo' })
  mix = updateMix(mix, { id: 'drums', action: 'solo' })
  assert.equal(gain(mix, 'guitar'), .42)
  assert.equal(gain(mix, 'drums'), 1)
  for (const id of ['bass', 'piano', 'other', 'vocals'] as const) assert.equal(gain(mix, id), 0)

  mix = updateMix(mix, { id: 'guitar', action: 'solo' })
  assert.equal(gain(mix, 'guitar'), 0)
  assert.equal(gain(mix, 'drums'), 1)
  mix = updateMix(mix, { id: 'drums', action: 'level', level: 75 })
  assert.equal(gain(mix, 'drums'), .75)
  assert.equal(gain(mix, 'guitar'), 0)
  mix = updateMix(mix, { id: 'drums', action: 'solo' })
  assert.equal(gain(mix, 'drums'), .75)
  assert.equal(gain(mix, 'guitar'), .42)
  assert.equal(gain(mix, 'bass'), 1)
  assert.equal(gain(mix, 'vocals'), 0)
})

test('mute cancels solo and solo brings a muted channel back at its previous level', () => {
  let mix = updateMix(defaultMix(), { id: 'piano', action: 'level', level: 63 })
  mix = updateMix(mix, { id: 'piano', action: 'solo' })
  mix = updateMix(mix, { id: 'piano', action: 'mute' })
  assert.equal(gain(mix, 'piano'), 0)
  assert.equal(gain(mix, 'other'), 1)
  mix = updateMix(mix, { id: 'piano', action: 'solo' })
  assert.equal(gain(mix, 'piano'), .63)
  assert.equal(gain(mix, 'other'), 0)
})

test('level changes unmute the channel and clamp its gain to the playback range', () => {
  let mix = updateMix(defaultMix(), { id: 'bass', action: 'mute' })
  for (const [level, expected] of [[35, .35], [-10, 0], [120, 1]]) {
    mix = updateMix(mix, { id: 'bass', action: 'level', level })
    assert.equal(gain(mix, 'bass'), expected)
    assert.equal(gain(mix, 'other'), 1)
  }
})

test('reset clears levels, mutes and solos without changing the prior mix', () => {
  let mix = updateMix(defaultMix(), { id: 'other', action: 'level', level: 0 })
  mix = updateMix(mix, { id: 'vocals', action: 'mute' })
  mix = updateMix(mix, { id: 'bass', action: 'solo' })
  const before = structuredClone(mix)
  const reset = updateMix(mix, { action: 'reset' })
  assert.deepEqual(reset, defaultMix())
  assert.equal(modified(reset), false)
  assert.deepEqual(mix, before)
})

test('empty and silent waveforms draw no SVG path', () => {
  for (const peaks of [[], [0], Array(512).fill(0)]) assert.equal(waveformPath(peaks), '')
})

test('waveforms produce finite SVG coordinates for single peaks and full-length tracks', () => {
  const peaks = Array.from({ length: 512 }, (_, i) => i / 511)
  for (const input of [[1], [0, .3, 1, 0], [NaN, 0, .5, Infinity], peaks]) {
    const path = waveformPath(input)
    assert.match(path, /^\s*[Mm]/)
    assert.match(path, /\d/)
    assert.doesNotMatch(path, /NaN|Infinity|undefined/)
  }
  assert.notEqual(waveformPath(peaks), waveformPath([...peaks].reverse()))
})
