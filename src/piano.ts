import type { Note } from './fingering.ts'
import { pitchName } from './pitch.ts'

// A page boundary can cut a held note in two. Keep the original attack for
// seeking and draw just the audible part on a linear time axis.
export function pianoPage(notes: Note[], start: number, end: number) {
  const sounding = notes.filter(n => n.time < end && n.time + n.duration > start)
  const pitches = sounding.length ? sounding.map(n => n.midi) : [60]
  const lo = Math.min(...pitches), hi = Math.max(...pitches)
  const count = Math.min(88, Math.max(17, hi - lo + 5))
  const low = Math.max(21, Math.min(109 - count, Math.floor((lo + hi - count + 1) / 2)))
  const keys = Array.from({ length: count }, (_, i) => low + count - 1 - i)
  const blocks = sounding.map(note => {
    const from = Math.max(note.time, start)
    const to = Math.min(note.time + note.duration, end)
    return {
      note, row: keys[0] - note.midi, left: (from - start) / (end - start), width: (to - from) / (end - start),
      held: note.time < start, continues: note.time + note.duration > end,
    }
  })
  return { keys, blocks, next: notes.find(n => n.time >= end) }
}

export function exportPiano(title: string, notes: Note[], bpm: number, beats: number) {
  const lines = [title, `Piano · ${bpm} BPM · ${beats}/4`, '', 'Mesure\tDébut (s)\tNote\tDurée (s)']
  for (const note of notes) {
    const measure = Math.floor(note.time * bpm / (beats * 60)) + 1
    lines.push([measure, note.time.toFixed(3), pitchName(note.midi), note.duration.toFixed(3)].join('\t'))
  }
  return lines.join('\n')
}
