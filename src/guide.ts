import { toTab, type Note, type Position, type TabNote } from './fingering.ts'
import { leadNotes, normalizeBends } from './lead.ts'

// Do not infer the hand position from a muted or open string. A repeated
// observation at the end of a long hold makes the cue useful after the hold.
export function tabPositions(notes: TabNote[], capo: number): Position[] {
  const anchors = new Map<number, Position>()
  for (const note of notes) {
    if (!note.fret || note.muted || note.estimate) continue
    for (const time of [note.time, note.time + note.duration - .1]) {
      if (time < note.time || (time !== note.time && time - note.time < .2)) continue
      const position: Position = anchors.get(time) ?? { time, confidence: 1, points: [] }
      position.points.push([note.fret + capo, note.string, 1])
      anchors.set(time, position)
    }
  }
  return [...anchors.values()].sort((a, b) => a.time - b.time)
}

// Only fill an actual hole between screens. Never layer audio transcription
// over a visible note, a held bend, the intro, or the end credits.
export function fillMissing(tab: TabNote[], audio: Note[], tuning: number[], capo: number) {
  const gaps: { start: number; end: number }[] = []
  let until = 0
  for (const n of tab) {
    if (until && n.time - until > .35) gaps.push({ start: until, end: n.time })
    until = Math.max(until, n.time + n.duration)
  }
  if (!gaps.length) return tab
  const melody = normalizeBends(leadNotes(audio))
  const extra = melody.flatMap(n => {
    const gap = gaps.find(g => n.time >= g.start && n.time < g.end - .1)
    if (!gap || n.velocity < .6 || n.duration < .1) return []
    return [{ ...n, duration: Math.min(n.duration, gap.end - n.time) }]
  })
  const inserted = toTab(extra, tuning, capo, tabPositions(tab, capo)).filter(n => n.estimate && n.estimate !== 'audio')
  return [...tab, ...inserted].sort((a, b) => a.time - b.time)
}
