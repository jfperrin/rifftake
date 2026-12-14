import type { Note } from './fingering.ts'

export type Chord = { time: number; end: number; name: string }

type Tone = Note & { muted?: boolean; string?: number }
type Match = Chord & { confirmed: number; size: number }
const major = 'C Db D Eb E F F# G Ab A Bb B'.split(' ')
const minor = 'C C# D Eb E F F# G G# A Bb B'.split(' ')

// Bit masks remove octave doublings and permit inversions. A seventh without
// a fifth is common on guitar, but only accept that voicing over its own bass.
const shapes = [
  { intervals: [0, 4, 7], suffix: '' },
  { intervals: [0, 3, 7], suffix: 'm' },
  { intervals: [0, 4, 7, 10], suffix: '7' },
  { intervals: [0, 3, 7, 10], suffix: 'm7' },
  { intervals: [0, 4, 7, 11], suffix: 'maj7' },
]
const catalog = new Map<number, { name: string; root: number; shell: boolean }>()
for (const [root, pitch] of major.entries()) {
  for (const { intervals, suffix } of shapes) {
    const name = (intervals[1] === 3 ? minor[root] : pitch) + suffix
    const mask = intervals.reduce((bits, n) => bits | (1 << ((root + n) % 12)), 0)
    catalog.set(mask, { name, root, shell: false })
    if (intervals.length === 4) {
      catalog.set(mask ^ (1 << ((root + 7) % 12)), { name, root, shell: true })
    }
  }
}

function recognize(tones: Tone[], broken: boolean): Match | undefined {
  if (tones.length < 3) return
  const classes = new Map<number, { strength: number; end: number }>()
  let mask = 0, bass = Infinity
  for (const n of tones) {
    const key = n.midi % 12
    mask |= 1 << key
    bass = Math.min(bass, n.midi)
    const previous = classes.get(key)
    classes.set(key, {
      strength: Math.max(previous?.strength ?? 0, n.velocity),
      end: Math.max(previous?.end ?? 0, n.time + n.duration),
    })
  }
  const shape = catalog.get(mask)
  if (!shape || (shape.shell && (broken || bass % 12 !== shape.root))) return
  const voices = [...classes.values()]
  const strength = voices.reduce((total, n) => total + n.strength, 0) / voices.length
  if (strength < (broken ? .55 : shape.shell ? .49 : .43)) return
  const time = tones[0].time
  const confirmed = tones.at(-1)!.time
  // A single pedal note need not extend the harmony over the next phrase.
  const ends = voices.map(n => n.end).sort((a, b) => b - a)
  const end = broken ? confirmed + tones.at(-1)!.duration : ends[1]
  return { time, end, name: shape.name, size: voices.length, confirmed }
}

function brokenChord(tones: Tone[], beat: number) {
  // For detached picking require a steady pulse, an octave-spanning pattern
  // or a repeated figure. Three consecutive melody notes aren't enough.
  if (tones.length < 4 || tones.some(n => n.technique)) return
  const span = tones.at(-1)!.time - tones[0].time
  const pulse = span / (tones.length - 1)
  if (pulse < .11 || pulse > beat * 1.1) return
  const keys = new Set(tones.map(n => n.midi % 12))
  if (keys.size > 4 || tones.length <= keys.size) return
  if (tones.every(n => n.string !== undefined) && new Set(tones.map(n => n.string)).size < 3) return
  const pitches = tones.map(n => n.midi)
  const repeated = tones.length >= 5 && new Set(pitches).size < pitches.length
  if (!repeated && Math.max(...pitches) - Math.min(...pitches) < 12) return
  for (let i = 1; i < tones.length; i++) {
    const gap = tones[i].time - tones[i - 1].time
    if (Math.abs(gap - pulse) > .3 * pulse || pitches[i] === pitches[i - 1]) return
  }
  return recognize(tones, true)
}

export function detectChords(notes: readonly Note[], bpm: number): Chord[] {
  const beat = 60 / Math.min(200, Math.max(50, Number.isFinite(bpm) && bpm > 0 ? bpm : 120))
  const window = Math.min(1.7, Math.max(.85, beat * 2.5))
  const sorted = notes.filter((n: Tone) => !n.muted && n.time >= 0 && Number.isFinite(n.time)
    && n.duration >= .07 && Number.isFinite(n.duration) && n.velocity >= .36 && n.velocity <= 1
    && Number.isInteger(n.midi) && n.midi >= 0 && n.midi <= 127).sort((a, b) => a.time - b.time)
  const chords: Match[] = []
  let first = 0
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i].time
    if (i + 1 < sorted.length && sorted[i + 1].time - t < .035) continue
    while (sorted[first].time < t - window) first++
    const last = chords.at(-1)
    const ringing = sorted.slice(first, i + 1).filter(n => n.time + n.duration >= t + .055)
    let match = recognize(ringing, false)
    // An earlier string can still be ringing as a new shape is struck.
    // Give a complete new chord precedence over that residual resonance.
    if (last && t > last.confirmed + .12) {
      match = recognize(ringing.filter(n => n.time > last.confirmed), false) ?? match
    }
    if (!match && i >= 2 && t - sorted[i - 2].time <= .10) {
      const strum = sorted.slice(first, i + 1).filter(n => t - n.time <= .10 && n.time + n.duration >= t)
      match = recognize(strum, false)
    }
    for (let count = Math.min(i + 1, 6); !match && count >= 4; count--) {
      match = brokenChord(sorted.slice(i + 1 - count, i + 1), beat)
    }
    if (!match) continue
    if (last && last.name === match.name && match.time <= last.end + beat * .9) {
      last.end = Math.max(last.end, match.end)
      last.confirmed = t
      continue
    }
    if (last && match.time <= last.confirmed) {
      // Let a rolled fourth pitch complete a triad before printing its name.
      if (match.size > last.size && t - last.confirmed < beat && match.time <= last.time + .04) {
        chords[chords.length - 1] = { ...match, time: last.time }
      }
      continue
    }
    if (last) last.end = Math.min(last.end, match.time)
    chords.push(match)
  }
  return chords.map(({ time, end, name }) => ({ time, end, name }))
}
