import type { Note, TabNote, Position } from './fingering.ts'
import type { Waveforms } from './mix.ts'
import type { Chord } from './chords.ts'
import type { Pitch } from './pitch.ts'

export const techniques = { bend: 'Bend', hammer: 'Hammer-on', pull: 'Pull-off', slide: 'Slide' }

export function fretText(n: TabNote) {
  if (n.muted) return 'x'
  if (n.label) return n.label
  const fret = String(n.fret)
  switch (n.technique) {
    case 'bend': return n.releaseEndTime !== undefined && n.targetMidi !== undefined ?
      fret + 'b' + (n.fret + n.targetMidi - n.midi) + 'r' + fret : fret + 'b'
    case 'hammer': return 'h' + fret
    case 'pull': return 'p' + fret
    case 'slide': return ((n.fromMidi ?? n.midi) > n.midi ? '\\' : '/') + fret
    default: return fret
  }
}

export type Score = {
  title: string
  duration: number
  bpm: number
  waveform: number[]
  notes: Note[]
  pitch?: Pitch
  positions?: Position[]
  stems?: Waveforms
  bass?: { notes: Note[]; pitch: Pitch }
  piano?: { notes: Note[] }
}

export type Track = Score & { file?: File; start?: number } & ({
  kind: 'demo' | 'video' | 'audio'
  url: string
} | {
  kind: 'youtube'
  videoId: string
  id: string
})

export const bassTuning = { name: 'E A D G', midi: [43, 38, 33, 28] }

export const tunings = [
  { name: 'Standard', midi: [64, 59, 55, 50, 45, 40] },
  { name: 'Drop D', midi: [64, 59, 55, 50, 45, 38] },
  { name: 'Mi bémol', midi: [63, 58, 54, 49, 44, 39] },
  { name: 'Ré standard', midi: [62, 57, 53, 48, 43, 38] },
  { name: 'Open G', midi: [62, 59, 55, 50, 43, 38] },
  { name: 'DADGAD', midi: [62, 57, 55, 50, 45, 38] },
]

export function label(midi: number, string: number) {
  const name = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'][midi % 12]
  return string === 0 && midi >= 60 ? name.toLowerCase() : name
}

export function clock(seconds: number) {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map(n => n.toString().padStart(2, '0')).join(':')
}

const videoId = /^[a-zA-Z0-9_-]{11}$/

// Accept an existing RiffTake score pasted into the import field. Copy only
// playback settings, never navigate to or request the pasted address.
export function riffTakeLink(input: string, origin: string) {
  try {
    const url = new URL(input.trim())
    const local = ['http://rifftake.local:5173', 'http://192.0.2.1:5173', 'http://192.0.2.2:5173',
      'http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:8787', 'http://127.0.0.1:8787']
    if (url.pathname !== '/' || url.username || url.password || (url.origin !== origin && !local.includes(url.origin))) return
    const id = url.searchParams.get('v')
    if (!id || !videoId.test(id)) return
    const params = new URLSearchParams({ v: id })
    for (const key of ['piste', 't', 'cases', 'decalage', 'paroles', 'relecture']) {
      const value = url.searchParams.get(key)
      if (value) params.set(key, value)
    }
    return { id, params, start: Number(params.get('t')) || 0 }
  } catch { return }
}

export function youtubeId(input: string) {
  const value = input.trim()
  if (videoId.test(value)) return value
  try {
    const url = new URL(value.includes('://') ? value : 'https://' + value)
    if (!['https:', 'http:'].includes(url.protocol)) return null
    const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '')
    const [, route, id] = url.pathname.split('/')
    const candidate = host === 'youtu.be' ? route :
      ['youtube.com', 'youtube-nocookie.com'].includes(host) ?
        route === 'watch' ? url.searchParams.get('v') :
          ['shorts', 'embed', 'live', 'v'].includes(route) ? id : null : null
    return candidate && videoId.test(candidate) ? candidate : null
  } catch {
    return null
  }
}

export function getBars(notes: TabNote[], duration: number, barSeconds: number) {
  const bars = Array.from({ length: Math.max(1, Math.ceil(duration / barSeconds)) }, (): TabNote[] => [])
  for (const note of notes) bars[Math.floor(note.time / barSeconds)]?.push(note)
  return bars
}

// Keep each attack as a distinct column, even in a fast run of double-digit frets.
// The playhead follows the same mapping between real seconds and printed columns.
export function layoutBar(notes: TabNote[], start: number, seconds: number, width: number) {
  const times = [...new Set(notes.map(note => note.time))]
  const wide = notes.some(n => fretText(n).length >= 3)
  const margin = Math.min(0.13, (wide ? 21 : 17) / width)
  const gap = Math.min((wide ? 36 : 27) / width, (1 - 2 * margin) / Math.max(1, times.length - 1))
  const positions = new Map<number, number>()
  let previous = margin - gap
  for (const [i, t] of times.entries()) {
    const limit = 1 - margin - gap * (times.length - 1 - i)
    const beat = (t - start) / seconds
    const slot = (i + 0.5) / times.length
    const x = Math.min(limit, Math.max(previous + gap, 0.42 * beat + 0.58 * slot))
    positions.set(t, x)
    previous = x
  }

  function interpolate(input: number, inverse: boolean) {
    let a = 0, b = 0
    for (const [t, x] of positions) {
      const dt = (t - start) / seconds
      const nextA = inverse ? x : dt
      const nextB = inverse ? dt : x
      if (input < nextA) return b + (input - a) * (nextB - b) / (nextA - a)
      a = nextA
      b = nextB
    }
    return b + (input - a) * (1 - b) / (1 - a)
  }
  return {
    positions,
    xAt: (time: number) => interpolate((time - start) / seconds, false),
    timeAt: (x: number) => start + seconds * interpolate(x, true),
  }
}

// A picked chord may begin a few milliseconds after the first attack that
// the fretboard layout grouped into a column. Use that same printed column.
export function chordColumn(times: number[], time: number) {
  return times.find(t => time >= t && time - t <= .04) ?? time
}

export function exportText(title: string, bars: TabNote[][], tuning: number[], capo: number, bpm: number, beats: number,
  chords: Chord[] = []) {
  const lines = [title, `${bpm} BPM · ${beats}/4 · ${tuning.length === 4 ? 'Basse · E A D G' : 'Capodastre ' + capo}`, '']
  const seconds = beats * 60 / bpm
  for (let i = 0; i < bars.length; i += 4) {
    const strings = tuning.map((midi, n) => label(midi, n).padStart(2) + '|')
    let heading = '   '
    let harmony = '   '
    for (const [k, bar] of bars.slice(i, i + 4).entries()) {
      const index = i + k
      const attacks = [...new Set(bar.map(note => note.time))]
      const names = new Map(chords.filter(c => Math.floor(c.time / seconds) === index)
        .map(c => [chordColumn(attacks, c.time), c.name]))
      const times = [...new Set([...attacks, ...names.keys()])].sort((a, b) => a - b)
      const count = Math.max(16, times.length)
      const width = Math.max(3, ...bar.map(n => fretText(n).length + 1), ...[...names.values()].map(s => s.length + 1))
      const rows = strings.map(() => Array<string>(count).fill('-'.repeat(width)))
      const labels = Array<string>(count).fill(' '.repeat(width))
      let last = -1
      times.forEach((time, j) => {
        const col = Math.min(count - times.length + j,
          Math.max(last + 1, Math.round((time * bpm / (beats * 60) - index) * count)))
        for (const n of bar) if (n.time === time) rows[n.string][col] = fretText(n).padEnd(width, '-')
        labels[col] = (names.get(time) ?? '').padEnd(width)
        last = col
      })
      rows.forEach((row, s) => { strings[s] += '-' + row.join('') + '-|' })
      heading += String(index + 1).padEnd(count * width + 3)
      harmony += ' ' + labels.join('') + '  '
    }
    lines.push(heading.trimEnd())
    if (harmony.trim()) lines.push(harmony.trimEnd())
    lines.push(...strings, '')
  }
  return lines.join('\n')
}
