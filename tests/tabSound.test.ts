import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { TabNote } from '../src/fingering.ts'
import { TabSound } from '../src/tabSound.ts'

class Param {
  value = 0
  changes: number[][] = []
  setValueAtTime(value: number, when: number) { this.changes.push([value, when]) }
  setTargetAtTime = this.setValueAtTime
  linearRampToValueAtTime = this.setValueAtTime
}
class Node {
  connect() {}
  disconnect() {}
}
class Voice extends Node {
  playbackRate = new Param()
  detune = new Param()
  buffer!: { getChannelData(): Float32Array }
  startAt = 0
  offset = 0
  stopAt = 0
  start(time: number, offset: number) { this.startAt = time; this.offset = offset }
  stop(time: number) { this.stopAt = time }
}
class Audio {
  voices: Voice[] = []
  outputs: Param[] = []
  currentTime = 10
  state = 'running'
  close() { this.state = 'closed' }
  resume() { return Promise.resolve() }
  createGain() {
    const gain = new Param()
    this.outputs.push(gain)
    return Object.assign(new Node(), { gain })
  }
  createBufferSource() {
    const source = new Voice()
    this.voices.push(source)
    return source
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length)
    return { getChannelData: () => data, sampleRate }
  }
}

const native = globalThis.AudioContext
afterEach(() => { globalThis.AudioContext = native })
function setup() {
  const ctx = new Audio()
  globalThis.AudioContext = (class { constructor() { return ctx } }) as unknown as typeof AudioContext
  return { ctx, sound: new TabSound() }
}
const note = (time: number, extra?: Partial<TabNote>): TabNote =>
  ({ time, midi: 69, duration: .5, string: 0, fret: 5, velocity: .75, ...extra })

test('schedules a chord once, skips muted and stale notes, keeps pitch when slowed down', async () => {
  const { ctx, sound } = setup()
  const notes = [note(3), note(2, { midi: 64, string: 1 }), note(1), note(2), note(2, { muted: true })]
  await sound.start(notes, 2, .5, .8)
  sound.tick(2)
  assert.equal(ctx.voices.length, 2)
  const a = ctx.voices[1]
  assert.equal(a.startAt, 10)
  assert.equal(a.stopAt, 11)
  const wave = a.buffer.getChannelData()
  // Infer the actual tuned fundamental from a full second of synthesized PCM.
  let periods = 0
  for (let i = 1; i < 24000; i++) if (wave[i] > 0 && wave[i - 1] <= 0) periods++
  assert.ok(Math.abs(periods * a.playbackRate.value - 440) < 1)
  const peak = (data: Float32Array) => data.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
  assert.ok(peak(wave) > .9 && peak(wave) <= 1)
  assert.ok(peak(wave.subarray(-2400)) < .03)

  ctx.currentTime = 11.92
  sound.tick(2.96)
  const repeated = ctx.voices.at(-1)!
  assert.equal(repeated.startAt, 12)
  assert.equal(repeated.buffer, a.buffer)
  assert.equal(notes[0].time, 3)
})

test('starts mid-bend at the current pitch and fades all queued voices on pause', async () => {
  const { ctx, sound } = setup()
  await sound.start([note(1, { technique: 'bend', targetMidi: 71, bendEndTime: 1.5 }),
    note(1.4, { string: 1 }), note(2)], 1.25, 2, .75)
  const bend = ctx.voices[0]
  assert.equal(ctx.voices.length, 2)
  assert.equal(bend.offset, .125 * bend.playbackRate.value)
  assert.deepEqual(bend.detune.changes, [[100, 10], [200, 10.125]])
  assert.equal(ctx.outputs[0].value, .75)
  sound.volume(0)
  assert.equal(ctx.outputs[0].changes.at(-1)![0], 0)
  sound.stop()
  sound.tick(2)
  assert.equal(ctx.voices.length, 2)
  assert.ok(ctx.voices.every(v => v.stopAt < 10.02))
  sound.dispose()
  assert.equal(ctx.state, 'closed')
})

test('a half-step bend plays its attack, rise, hold and return as one pluck', async () => {
  const { ctx, sound } = setup()
  const half = note(218.326, { duration: .4, technique: 'bend', targetMidi: 70,
    bendStartTime: 218.384, bendEndTime: 218.463, releaseStartTime: 218.523, releaseEndTime: 218.613 })
  await sound.start([half], half.time, 1, .6)
  assert.equal(ctx.voices.length, 1)
  const contour = ctx.voices[0].detune.changes.map(([pitch, time]) => [pitch, +time.toFixed(3)])
  assert.deepEqual(contour, [[0, 10], [0, 10.058], [100, 10.137], [100, 10.197], [0, 10.287]])
})

test('seeking through a slowed bend starts at the correct pitch in each phase', async () => {
  const { ctx, sound } = setup()
  const bend = note(20, { duration: .875, technique: 'bend', targetMidi: 71,
    bendStartTime: 20.125, bendEndTime: 20.375, releaseStartTime: 20.5, releaseEndTime: 20.75 })
  const at = async (time: number) => {
    await sound.start([bend], time, .5, .7)
    return ctx.voices.at(-1)!.detune.changes
  }
  assert.deepEqual(await at(20.25), [[100, 10], [200, 10.25], [200, 10.5], [0, 11]])
  assert.deepEqual(await at(20.4375), [[200, 10], [200, 10.125], [0, 10.625]])
  assert.deepEqual(await at(20.625), [[100, 10], [0, 10.25]])
  assert.deepEqual(await at(20.8125), [[0, 10]])
})

test('incomplete timing data does not reverse a held bend or distort a slide', async () => {
  const { ctx, sound } = setup()
  await sound.start([note(1, { technique: 'bend', bendEndTime: 1.25, bendStartTime: 1.45,
    releaseStartTime: 1.4, releaseEndTime: 1.3 })], 1, 1, 1)
  assert.deepEqual(ctx.voices[0].detune.changes, [[0, 10], [200, 10.25]])
  await sound.start([note(0, { technique: 'slide', fromMidi: 72 })], .045, 1, 1)
  assert.deepEqual(ctx.voices[1].detune.changes, [[150, 10], [0, 10.045]])
})

test('a late audio resume cannot restart an abandoned selection', async () => {
  const { ctx, sound } = setup()
  ctx.state = 'suspended'
  const first = sound.start([note(0)], 0, 1, 1)
  ctx.state = 'running'
  await sound.start([note(3)], 3, 1, 1)
  await first
  assert.equal(ctx.voices.length, 1)
  sound.dispose()
})

test('reusing a string damps it without altering the tab, and limits long sustains', async () => {
  const { ctx, sound } = setup()
  const first = note(0)
  await sound.start([first, note(0, { string: 1, duration: 600 }), note(.25)], 0, .25, 1)
  assert.equal(first.duration, .5)
  assert.deepEqual(ctx.voices.map(v => v.stopAt), [11, 14])
  await sound.start([first, note(.25, { duration: .1 })], .4, 1, 1)
  assert.equal(ctx.voices.length, 2, 'seeking past a damping note must not revive the first one')
})

test('limits scheduled voices on unusually dense material', async () => {
  const { ctx, sound } = setup()
  await sound.start(Array.from({ length: 1000 }, (_, i) => note(i / 10000, { string: i % 6 })), 0, 1, 1)
  assert.ok(ctx.voices.length > 0 && ctx.voices.length <= 24)
})

test('plays low bass notes and simultaneous piano keys without string numbers', async () => {
  const { ctx, sound } = setup()
  await sound.start([note(0, { midi: 28, string: 3, fret: 0 })], 0, 1, .8)
  assert.equal(ctx.voices.length, 1)
  await sound.start([21, 60, 64, 67, 108].map(midi => ({ midi, time: 0, duration: .6, velocity: .9 })), 0, 1, .8)
  assert.equal(ctx.voices.length, 6)
  assert.ok(ctx.voices.slice(1).every(voice => voice.stopAt === 10.6))
})
