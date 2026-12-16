import type { Note } from './fingering.ts'

export type Passage = { start: number; end: number }
export type Part = 'guitar' | 'lead' | 'bass' | 'piano' | 'visual'

export function parseTime(value: string) {
  const match = /^(?:(\d+):)?(\d{1,2}(?:[.,]\d+)?)$/.exec(value.trim())
  if (!match) return NaN
  const seconds = Number(match[2].replace(',', '.'))
  return seconds < 60 ? Number(match[1] || 0) * 60 + seconds : NaN
}

export function onlyPassages(notes: Note[], passages: Passage[]) {
  return notes.flatMap(n => {
    const section = passages.find(p => n.time >= p.start && n.time < p.end)
    return section ? [{ ...n, duration: Math.min(n.duration, section.end - n.time) }] : []
  })
}

// Estimate phrases, not isolated attacks. Favor continuous, changing melodies
// over strumming the same chord. The editor always exposes the estimated bounds.
export function suggestPassages(guitar: Note[], melody: Note[], duration: number, waveform: number[]): Passage[] {
  const sections: Passage[] = []
  const levels = [...waveform].sort((a, b) => a - b)
  const floor = (levels[Math.floor(levels.length * .9)] ?? 0) * .58
  const voiced = melody.filter(n => n.velocity >= .42 && n.duration >= .06 &&
    (waveform[Math.floor(n.time / duration * waveform.length)] ?? 1) >= floor)
  let a = 0, b = 0
  for (let i = 0; i < voiced.length; i++) {
    const window = voiced.slice(i, i + 5)
    if (window.length < 3) break
    const first = window[0]
    const last = window.at(-1)!
    if (last.time - first.time > 4.5) continue
    const pitches = new Set(window.map(n => n.midi))
    // Two clearly articulated bends can open a solo on just two pitches.
    // Counting the intermediate semitones as attacks would hide that fact.
    if (pitches.size < 3 && (pitches.size < 2 || window.filter(n =>
      n.technique === 'bend' && (n.confidence ?? 0) >= .8 && n.bendEndTime !== undefined &&
      n.targetMidi !== undefined && pitches.has(n.targetMidi)).length < 2)) continue
    const register = window.map(n => n.midi).sort((a, b) => a - b)
    const median = register[Math.floor(window.length / 2)]
    while (a < guitar.length && guitar[a].time < first.time - .05) a++
    while (b < guitar.length && guitar[b].time < last.time + .06) b++
    const density = (b - a) / window.length
    if (median < 55 || density > 2.8 || (median < 63 && density > 1.65)) continue
    const start = Math.max(0, first.time - .25)
    const end = Math.min(duration, last.time + last.duration + .4)
    const prev = sections.at(-1)
    if (prev && prev.end + 5 >= start) prev.end = Math.max(end, prev.end)
    else sections.push({ start, end })
  }
  return sections.filter(s => s.end - s.start >= Math.min(3, duration * .4))
    .map(s => ({ start: Math.floor(s.start), end: Math.min(duration, Math.ceil(s.end)) }))
}
