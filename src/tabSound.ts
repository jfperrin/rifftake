import type { Note, TabNote } from './fingering.ts'

export type PlayableNote = Note & Partial<Pick<TabNote, 'muted' | 'string'>>

const RATE = 24000
const RING = 4
const AHEAD = 0.1
const MAX_VOICES = 24
const clamp = (x: number) => Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0

// One pluck per pitch, reused across repetitions and tempo changes. The first
// period models a pick near the bridge. Each following pass along the string
// loses energy and damps its upper harmonics faster than the fundamental.
function pluck(ctx: AudioContext, midi: number) {
  const hz = 440 * 2 ** ((midi - 69) / 12)
  const period = Math.round(RATE / hz)
  const buffer = ctx.createBuffer(1, RATE * RING, RATE)
  const wave = buffer.getChannelData(0)
  const harmonics = Math.min(16, Math.floor(7500 / hz))
  for (let k = 1; k <= harmonics; k++) {
    const amplitude = Math.sin(k * Math.PI * .19) / k ** 1.5
    for (let i = 0; i < period; i++) {
      wave[i] += amplitude * Math.sin(2 * Math.PI * k * i / period)
    }
  }
  const peak = Math.max(...wave.subarray(0, period))
  for (let i = 0; i < period; i++) wave[i] /= peak
  const damping = Math.min(.21, .12 * (period / 100) ** 2)
  const decay = Math.exp(-1.15 / hz)
  for (let i = 0; i < wave.length - period; i++) {
    const neighbours = wave[i ? i - 1 : period - 1] + wave[i + 1]
    wave[i + period] = decay * (wave[i] * (1 - 2 * damping) + neighbours * damping)
  }
  // Compensate for rounding the delay to an integer number of samples.
  return { buffer, rate: period * hz / RATE }
}

function articulation(param: AudioParam, note: Note, when: number, elapsed: number, speed: number) {
  const curve: [seconds: number, cents: number][] = []
  if (note.technique === 'bend') {
    const height = 100 * ((note.targetMidi ?? note.midi + 2) - note.midi)
    const { time, bendStartTime, bendEndTime, releaseStartTime, releaseEndTime } = note
    const peak = bendEndTime !== undefined && Number.isFinite(bendEndTime) && bendEndTime > time
      ? bendEndTime : time + Math.min(.22, note.duration * .6)
    curve.push([0, 0])
    if (bendStartTime !== undefined && bendStartTime > time && bendStartTime < peak) {
      curve.push([bendStartTime - time, 0])
    }
    curve.push([peak - time, height])
    const release = releaseStartTime ?? peak
    if (releaseEndTime !== undefined && Number.isFinite(releaseEndTime) && release >= peak && releaseEndTime > release) {
      if (release > peak) curve.push([release - time, height])
      curve.push([releaseEndTime - time, 0])
    }
  } else if (note.technique === 'slide') {
    curve.push([0, 100 * ((note.fromMidi ?? note.midi) - note.midi)])
    curve.push([Math.min(.09, note.duration * .65), 100 * ((note.targetMidi ?? note.midi) - note.midi)])
  } else return

  // A seek or loop can join any point of the rise, hold or release.
  let i = 0
  while (i + 1 < curve.length && curve[i + 1][0] <= elapsed) i++
  const [start, cents] = curve[i]
  const next = curve[i + 1]
  const pitch = next ? cents + (next[1] - cents) * (elapsed - start) / (next[0] - start) : cents
  param.setValueAtTime(pitch, when)
  for (let j = i + 1; j < curve.length; j++) {
    const [time, value] = curve[j]
    param.linearRampToValueAtTime(value, when + (time - elapsed) / speed)
  }
}

export class TabSound {
  private ctx?: AudioContext
  private output?: GainNode
  private cache = new Map<number, ReturnType<typeof pluck>>()
  private voices = new Set<AudioBufferSourceNode>()
  private notes: PlayableNote[] = []
  private cursor = 0
  private speed = 1

  async start(notes: PlayableNote[], time: number, speed: number, volume: number) {
    this.stop()
    const ctx = this.ctx ??= new AudioContext()
    const output = this.output = ctx.createGain()
    output.gain.value = clamp(volume)
    output.connect(ctx.destination)
    if (ctx.state !== 'running') await ctx.resume()
    if (this.output !== output) return // Paused or sought during resume().
    this.speed = speed > 0 && Number.isFinite(speed) ? speed : 1
    this.notes = notes.filter(n => !n.muted && n.duration > 0 && n.time > time - RING * this.speed &&
      Number.isInteger(n.midi) && n.midi >= 21 && n.midi <= 108).sort((a, b) => a.time - b.time)
    // A manual edit can move a note onto a string that is still ringing.
    // Shorten that string only, leaving the displayed score untouched.
    const next = new Map<number, number>()
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const n = this.notes[i]
      // Piano notes share a key only when they have the same pitch.
      const key = n.string ?? n.midi
      const end = next.get(key)
      if (end !== undefined && n.time + n.duration > end) {
        this.notes[i] = { ...n, duration: end - n.time }
      }
      next.set(key, n.time)
    }
    this.tick(time)
  }

  tick(time: number) {
    const { ctx, output, notes, speed, voices } = this
    if (!ctx || !output || !Number.isFinite(time)) return
    const now = ctx.currentTime
    while (this.cursor < notes.length && notes[this.cursor].time <= time + AHEAD * speed) {
      const n = notes[this.cursor++]
      const elapsed = Math.max(0, time - n.time)
      const length = Math.min(n.duration, RING * speed) - elapsed
      if (length <= 0 || voices.size >= MAX_VOICES) continue
      const when = now + Math.max(0, (n.time - time) / speed)
      const duration = length / speed
      const sound = this.cache.get(n.midi) ?? pluck(ctx, n.midi)
      this.cache.set(n.midi, sound)

      const source = ctx.createBufferSource()
      source.buffer = sound.buffer
      source.playbackRate.value = sound.rate
      articulation(source.detune, n, when, elapsed, speed)
      const gain = ctx.createGain()
      const legato = n.technique === 'hammer' || n.technique === 'pull'
      const amplitude = (legato ? .12 : .16) * (.5 + .5 * clamp(n.velocity))
      gain.gain.setValueAtTime(0, when)
      gain.gain.linearRampToValueAtTime(amplitude, when + Math.min(.003, duration / 3))
      gain.gain.setValueAtTime(amplitude, when + duration - Math.min(.035, duration / 3))
      gain.gain.linearRampToValueAtTime(0, when + duration)
      source.connect(gain)
      gain.connect(output)
      voices.add(source)
      source.onended = () => {
        source.disconnect()
        gain.disconnect()
        voices.delete(source)
        if (!voices.size && this.output !== output) output.disconnect()
      }
      source.start(when, elapsed / speed * sound.rate)
      source.stop(when + duration)
    }
  }

  volume(value: number) {
    if (this.ctx && this.output) {
      this.output.gain.setTargetAtTime(clamp(value), this.ctx.currentTime, .008)
    }
  }

  stop() {
    this.notes = []
    this.cursor = 0
    if (!this.ctx || !this.output) return
    const now = this.ctx.currentTime
    this.output.gain.setTargetAtTime(0, now, .003)
    for (const voice of this.voices) voice.stop(now + .015)
    if (!this.voices.size) this.output.disconnect()
    this.voices = new Set()
    this.output = undefined
  }

  dispose() {
    this.stop()
    if (this.ctx) void this.ctx.close()
    this.ctx = undefined
    this.cache.clear()
  }
}
