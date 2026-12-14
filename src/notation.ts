import type { TabNote, Technique } from './fingering.ts'

export type Entry = { note: TabNote; x: number; font: number }
export type Mark = {
  kind: Technique; left: number; right: number; down?: boolean; amount?: string; release?: boolean
}

export function bendAmount(note: TabNote) {
  if (note.technique !== 'bend' || note.targetMidi === undefined) return undefined
  return ['', '½', 'full', '1½', '2'][note.targetMidi - note.midi] || undefined
}

export function slideDown(n: TabNote) {
  if (n.label) return n.label.includes('\\')
  return n.fromMidi !== undefined ? n.midi < n.fromMidi : (n.targetMidi ?? n.midi) < n.midi
}

// Each x is in page pixels, so a connection can cross a measure boundary.
// Return offsets relative to the owning fret. When one end is off-page,
// keep a short symbol at the visible fret instead of drawing across a rest.
export function notation(entries: Entry[]) {
  const groups = Array.from({ length: 6 }, () => [] as Entry[])
  for (const e of entries) groups[e.note.string].push(e)
  const marks = new Map<TabNote, Mark>()
  const inset = (e: Entry) => Math.ceil((e.note.fret >= 10 ? .73 : .55) * e.font)
  for (const row of groups) {
    for (const [i, entry] of row.entries()) {
      const { note: n, x } = entry
      const kind = n.technique
      if (!kind || n.muted) continue
      const next = row[i + 1]
      if (kind === 'bend') {
        const space = next ? next.x - x - inset(next) : 40
        const left = Math.min(inset(entry) + 1, Math.max(3, space - 11))
        const release = n.releaseEndTime !== undefined
        const right = left + Math.max(9, Math.min(release ? 30 : 19, space - left - 2))
        marks.set(n, { kind, left, right, release, amount: bendAmount(n) })
        continue
      }

      // On-screen “7h9” labels the departure. The audio model labels the
      // arrival and gives the departure time. A leading slash is a slide-in.
      const forward = !!n.label && /^\d/.test(n.label)
      const other = forward ? next : row[i - 1]
      const linked = other && !other.note.muted &&
        (forward ? other.note.midi === n.targetMidi :
          n.fromTime !== undefined && Math.abs(other.note.time - n.fromTime) < .041)
      const from = forward ? entry : other
      const to = forward ? other : entry
      const pad = inset(entry)
      let left = forward ? pad : -pad - 15
      let right = forward ? pad + 15 : -pad
      if (linked) {
        const d = to.x - from.x
        const gap = kind === 'slide' ? 1 : .45
        left = from.x - x + Math.min(inset(from) * gap, d * .45)
        right = to.x - x - Math.min(inset(to) * gap, d * .45)
        if (right - left < 9) {
          const center = (left + right) / 2
          left = center - 4.5
          right = center + 4.5
        }
      }
      marks.set(n, { kind, left, right, down: kind === 'slide' && slideDown(n) })
    }
  }
  return marks
}
