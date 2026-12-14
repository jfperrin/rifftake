import type { TabNote } from './fingering.ts'
import type { Passage } from './passages.ts'

// Absolute timestamps in the original audio, independent of tempo. The FFT
// samples are in tenths of a MIDI semitone. Zero marks an unknown pitch.
export type Pitch = { step: number; values: number[] }
type Column = { index: number; xAt: (t: number) => number; timeAt: (x: number) => number }

export function restrictPitch(source: Pitch, passages: Passage[]): Pitch {
  const { step, values } = source
  const result = new Array<number>(values.length).fill(0)
  for (const { start, end } of passages) {
    const stop = Math.min(values.length, Math.ceil(end / step))
    for (let i = Math.max(0, Math.ceil(start / step)); i < stop; i++) result[i] = values[i]
  }
  return { step, values: result }
}

export function pitchName(midi: number) {
  const n = Math.round(midi)
  const names = ['Do', 'Do♯', 'Ré', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si']
  return names[n % 12] + (Math.floor(n / 12) - 1)
}

export function pitchAt({ step, values }: Pitch, time: number) {
  if (time < 0) return
  const value = values[Math.round(time / step)]
  return value ? value / 10 : undefined
}

// The tablature spreads neighbours apart for legibility. Use the same
// per-measure mapping in both directions, including at a page boundary.
export function pitchPage(pitch: Pitch, columns: Column[], seconds: number, width: number, bends: TabNote[]) {
  const first = columns[0].index
  const start = first * seconds
  const end = (first + columns.length) * seconds
  const size = width / columns.length
  const column = (x: number) => Math.max(0, Math.min(columns.length - 1, Math.floor(x)))
  function xAt(time: number) {
    const i = column(time / seconds - first)
    return (i + columns[i].xAt(time)) * size
  }
  function timeAt(x: number) {
    const relative = Math.min(1, Math.max(0, x / width)) * columns.length
    const i = column(relative)
    return columns[i].timeAt(relative - i)
  }

  const { values, step } = pitch
  const from = Math.ceil(start / step)
  const until = Math.min(values.length, Math.ceil(end / step))
  let low = Infinity, high = -Infinity
  const highlights = bends.filter(n => n.time < end && n.time + n.duration > start)
  function bendAt(time: number, midi: number) {
    return highlights.find(n => n.time <= time && time < n.time + n.duration &&
      midi >= n.midi - 1 && midi <= (n.targetMidi ?? n.midi + 2) + 1)
  }
  for (let i = from; i < until; i++) {
    if (!values[i]) continue
    low = Math.min(low, values[i] / 10)
    high = Math.max(high, values[i] / 10)
  }
  const ticks: number[] = []
  const bottom = Math.floor(low + .15)
  const top = Math.max(bottom + 1, Math.ceil(high - .15))
  const stride = Math.max(1, Math.ceil((top - bottom) / 4))
  const yAt = (midi: number) => 10 + 80 * (top - midi + .2) / (top - bottom + .4)
  if (low <= high) {
    for (let n = bottom; n <= top; n += stride) ticks.push(n)
  }
  const paths = ['', '']
  let previous = '', lastKind = 0
  for (let i = from; i < until; i++) {
    if (!values[i]) { previous = ''; continue }
    const t = i * step
    const midi = values[i] / 10
    const kind = bendAt(t, midi) ? 1 : 0
    const point = xAt(t).toFixed(2) + ' ' + yAt(midi).toFixed(2)
    // Keep silences and sharp jumps separate. A diagonal between picked
    // notes could otherwise look like a slow bend.
    if (!previous || Math.abs(values[i] - values[i - 1]) > 9) paths[kind] += 'M' + point
    else paths[kind] += (kind === lastKind ? '' : 'M' + previous) + 'L' + point
    lastKind = kind
    previous = point
  }
  return { ticks, paths, xAt, yAt, timeAt, bendAt, start, end }
}
