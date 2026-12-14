/** Times are in seconds. String 0 is the high E and frets are relative to the capo. */
export type Technique = 'bend' | 'slide' | 'pull' | 'hammer'
export type Note = {
  time: number; duration: number; midi: number; velocity: number
  technique?: Technique; targetMidi?: number; fromTime?: number; fromMidi?: number
  confidence?: number; bendEndTime?: number; annotation?: string
}
export type TabNote = Note & { string: number; fret: number; label?: string; muted?: boolean }

const STANDARD = [64, 59, 55, 50, 45, 40]
const ATTACK_WINDOW = 0.04
const LAST_FRET = 24
const MAX_STRETCH = 4

type Shape = {
  notes: TabNote[]
  low: number
  high: number
  from: number
  to: number
  cost: number
  previous?: Shape
  ringing: TabNote[]
}

// A lower finger can form a barre under higher fingers, but not across an
// open string or a lower fret. Notes are already in string order here.
function fingers(notes: TabNote[]): number {
  let count = 0
  for (let i = 0; i < notes.length; i++) {
    const fret = notes[i].fret
    if (!fret) continue
    let j = i - 1
    while (j >= 0 && notes[j].fret > fret) j--
    if (j < 0 || notes[j].fret !== fret) count++
  }
  return count
}

function shapes(group: Note[], tuning: number[], capo: number): Shape[] {
  // Bound the search even on very dense recordings with many overtones.
  const pitches = group.sort((a, b) => b.velocity - a.velocity)
    .slice(0, 8).sort((a, b) => b.midi - a.midi)
  const options = pitches.map(note => tuning.flatMap((open, string) => {
    const fret = note.midi - open - capo
    return fret >= 0 && fret + capo <= LAST_FRET ? [{ ...note, string, fret }] : []
  }))

  const result: Shape[] = []
  const selected: TabNote[] = []
  let bestSize = 0
  // Higher pitches go on higher strings. Prefer a complete chord, and only
  // if necessary compare partial voicings by confidence and reach.
  function visit(index: number, next: number, low: number, high: number, lost: number) {
    if (selected.length + Math.min(options.length - index, 6 - next) < bestSize) return
    if (index === options.length) {
      if (!selected.length || fingers(selected) > 4) return
      if (selected.length > bestSize) {
        bestSize = selected.length
        result.length = 0
      }
      const gaps = selected.at(-1)!.string - selected[0].string + 1 - selected.length
      const openBends = selected.filter(n => n.technique === 'bend' && !n.fret).length
      const cost = lost * 6 + high * 0.04 + (high - low) ** 2 * 0.12 + gaps * 0.1 + openBends * 3
      const from = Math.max(1, Math.min(low, high - 3))
      const to = low || LAST_FRET
      result.push({ notes: selected.slice(), low, high, from, to, cost, ringing: [] })
      return
    }

    for (const note of options[index]) {
      if (note.string < next) continue
      const min = low && note.fret ? Math.min(low, note.fret) : low || note.fret
      const max = Math.max(high, note.fret)
      if (max - min > MAX_STRETCH) continue
      selected.push(note)
      visit(index + 1, note.string + 1, min, max, lost)
      selected.pop()
    }
    visit(index + 1, next, low, high, lost + pitches[index].velocity)
  }
  visit(0, 0, 0, 0, 0)
  // Dense clusters can produce many equally incomplete fingerings. Bound
  // pairwise transition work to at most 16 × 16 per attack.
  return result.length > 16 ? result.sort((a, b) => a.cost - b.cost).slice(0, 16) : result
}

function releases(held: TabNote, shape: Shape): boolean {
  return shape.notes.some(n => n.string === held.string || n.midi === held.midi)
    || !!(held.fret && shape.low &&
      (held.fret < shape.high - MAX_STRETCH || held.fret > shape.low + MAX_STRETCH))
}

// Onsets grouped into a chord may have moved earlier by ATTACK_WINDOW.
function links(a: TabNote, b: TabNote) {
  if (a.string !== b.string || a.midi !== b.fromMidi || b.fromTime === undefined ||
      b.fromTime < a.time || b.fromTime > a.time + ATTACK_WINDOW) return false
  const step = b.fret - a.fret
  if (b.technique === 'slide') return !!(a.fret && b.fret && step)
  if (a.fret && b.fret && Math.abs(step) > MAX_STRETCH) return false
  return b.technique === 'pull' ? step < 0 : b.technique === 'hammer' && step > 0
}

function transition(previous: Shape, current: Shape): number {
  const a = previous.notes[0]
  const b = current.notes[0]
  const elapsed = b.time - a.time
  // [from, to] is the range of possible index-finger positions. Charge
  // only the minimum distance the hand must move between two shapes.
  let cost = 0.45 * Math.max(0, previous.from - current.to, current.from - previous.to)
  if (previous.notes.length === 1 && current.notes.length === 1) {
    cost += Math.abs(a.string - b.string) * (a.midi === b.midi ? 2 : 0.09)
  }
  // Shifting is easier after a pause. Avoid cutting off a sustained bass
  // note to play a melody if there is another comfortable string available.
  cost *= Math.max(0, 1 - elapsed / 1.5)
  for (const note of current.notes) {
    if (note.fromTime !== undefined && previous.ringing.some(n => links(n, note))) {
      // Even a long intentional slide should beat the shortest hand shift.
      cost -= note.technique === 'slide' ? 5 : 2
    }
  }
  for (const note of previous.ringing) {
    const tail = note.time + note.duration - b.time
    if (tail > 0.05 && releases(note, current) && !current.notes.some(n => n.midi === note.midi)) {
      cost += Math.min(1, tail * 2)
    }
  }
  return cost
}

/** Find a low-movement path through successive chord shapes. */
export function toTab(notes: Note[], tuning: number[] = STANDARD, capo = 0): TabNote[] {
  if (tuning.length !== 6 || !tuning.every(Number.isInteger)
    || !Number.isInteger(capo) || capo < 0 || capo > LAST_FRET) return []
  const sorted = notes.filter(n => Number.isFinite(n.time) && n.time >= 0
    && Number.isFinite(n.duration) && n.duration > 0 && Number.isFinite(n.velocity)
    && Number.isInteger(n.midi) && tuning.some(t => n.midi >= t + capo && n.midi <= t + LAST_FRET))
    .sort((a, b) => a.time - b.time)

  let previous: Shape[] = []
  let cursor = 0
  while (cursor < sorted.length) {
    const time = sorted[cursor].time
    const group = new Map<number, Note>()
    while (cursor < sorted.length && sorted[cursor].time <= time + ATTACK_WINDOW) {
      const n = sorted[cursor++]
      const duplicate = group.get(n.midi)
      group.set(n.midi, {
        ...(duplicate && duplicate.velocity > n.velocity ? duplicate : n), time, midi: n.midi,
        velocity: Math.max(n.velocity, duplicate?.velocity ?? 0),
        duration: Math.max(n.duration + (n.time - time), duplicate?.duration ?? 0),
      })
    }
    const current = shapes([...group.values()], tuning, capo)
    for (const shape of current) {
      let best = Infinity
      for (const candidate of previous) {
        const score = candidate.cost + transition(candidate, shape)
        if (score < best) {
          best = score
          shape.previous = candidate
        }
      }
      if (shape.previous) {
        shape.cost += best
        if (time - shape.previous.notes[0].time < 1.5) {
          const clamp = (fret: number) => Math.min(shape.to, Math.max(shape.from, fret))
          shape.from = clamp(shape.previous.from)
          shape.to = clamp(shape.previous.to)
        }
        shape.ringing = shape.previous.ringing.filter(n =>
          n.time + n.duration > time && !releases(n, shape))
      }
      // Free older fingers first. An open string only has to stop when
      // it falls under a new barre.
      const held = shape.ringing.sort((a, b) =>
        Number(!a.fret) - Number(!b.fret) || a.time - b.time)
      shape.ringing = [...shape.notes, ...held].sort((a, b) => a.string - b.string)
      for (const n of held) {
        if (fingers(shape.ringing) <= 4) break
        shape.ringing.splice(shape.ringing.indexOf(n), 1)
      }
    }
    previous = current
  }

  // Backtrack first. During the search, notes are shared by competing paths.
  const path: Shape[] = []
  let last: Shape | undefined = previous.sort((a, b) => a.cost - b.cost)[0]
  while (last) {
    path.push(last)
    last = last.previous
  }
  const strings: (TabNote | undefined)[] = []
  return path.reverse().flatMap(shape => {
    const time = shape.notes[0].time
    for (const n of shape.previous?.ringing ?? []) {
      if (n.time + n.duration > time && !shape.ringing.includes(n)) n.duration = time - n.time
    }
    for (const note of shape.notes) {
      const source = strings[note.string]
      if (note.technique === 'bend' && !note.fret) {
        delete note.technique
        delete note.targetMidi
        delete note.bendEndTime
        delete note.confidence
      } else if (note.technique && note.technique !== 'bend') {
        if (source && links(source, note)) note.fromTime = source.time
        else {
          // A passage cut, a new tuning or a competing chord can remove
          // the departure note. Keep the attack without a broken link.
          delete note.technique
          delete note.fromTime
          delete note.fromMidi
          delete note.confidence
        }
      }
      strings[note.string] = note
    }
    return shape.notes
  })
}
