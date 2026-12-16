/** Times are in seconds. String 0 is the high E and frets are relative to the capo. */
export type Technique = 'bend' | 'slide' | 'pull' | 'hammer'
export type Note = {
  time: number; duration: number; midi: number; velocity: number
  technique?: Technique; targetMidi?: number; fromTime?: number; fromMidi?: number
  confidence?: number; bendStartTime?: number; bendEndTime?: number; annotation?: string
  releaseStartTime?: number; releaseEndTime?: number
}
export type TabNote = Note & {
  string: number; fret: number; label?: string; muted?: boolean
  estimate?: 'image' | 'memory' | 'audio'
  review?: 'jump'
}
export type Position = {
  time: number; confidence: number; points: [fret: number, string: number, score: number][]
}

const STANDARD = [64, 59, 55, 50, 45, 40]
const ATTACK_WINDOW = 0.04
const LAST_FRET = 24
const MAX_STRETCH = 4
const HAND_MEMORY = 3
const FRET_COST = .04
const RAPID_SHIFT = .55
const LARGE_SHIFT = 10

type Shape = {
  notes: TabNote[]
  low: number
  high: number
  from: number
  to: number
  cost: number
  confirmed: boolean
  fixed: boolean
  handTime: number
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

// A frame casts at most one vote per possible fingering, even if several
// fingers support a bend. The string moves sideways, the base fret stays put.
function support(note: TabNote, frame: Position, capo: number) {
  if (!note.fret) return 0
  const tolerance = note.technique === 'bend' ? 2 : .75
  let best = 0
  for (const [fret, string, score] of frame.points) {
    const along = Math.max(0, Math.abs(note.fret + capo - fret) - .45)
    const across = Math.max(0, Math.abs(note.string - string) - tolerance)
    best = Math.max(best, score * (1 - .75 * along - .9 * across))
  }
  const vote = best * frame.confidence
  return vote >= .2 ? vote : 0
}

function weighPositions(options: TabNote[], frames: Position[], capo: number, guide: Map<TabNote, number>, confirmed: Set<TabNote>) {
  const { time, duration } = options[0]
  const scores = options.map(() => 0)
  const latest = options.map(() => -Infinity)
  const firstClear = options.map(() => Infinity)
  const lastClear = options.map(() => -Infinity)
  let anchor: number | undefined
  let total = 0
  for (let i = frames.length - 1; i >= 0; i--) {
    const frame = frames[i]
    if (frame.time > time + Math.max(.084, duration)) continue
    // Keep a short consensus around the latest compatible view. Older
    // positions can bridge a cut, but must not drown out an actual shift.
    const age = Math.max(0, time - frame.time)
    const distance = Math.max(0, (anchor ?? frame.time) - frame.time - .18)
    if (distance >= .5) break
    const votes = options.map(note => support(note, frame, capo))
    if (!votes.some(Boolean)) continue
    anchor ??= Math.min(time, frame.time)
    const weight = (1 - distance / .5) / (1 + 3 * Math.max(0, frame.time - time - .35))
    total += weight
    votes.forEach((vote, j) => {
      if (!vote) return
      scores[j] += weight * vote * (1 - age / HAND_MEMORY)
      latest[j] = Math.max(latest[j], frame.time)
      if (vote >= .45 && age <= .15) {
        firstClear[j] = Math.min(firstClear[j], frame.time)
        lastClear[j] = Math.max(lastClear[j], frame.time)
      }
    })
  }
  // When the image cannot distinguish two strings, the path through
  // neighbouring notes decides. Do not attribute that choice to the camera.
  const best = Math.max(...scores)
  const decisive = best > 0 && scores.filter(score => score >= best * .9).length === 1
  options.forEach((note, i) => {
    if (scores[i]) guide.set(note, 4 * scores[i] / total)
    note.estimate = !decisive || scores[i] !== best ? 'audio'
      : time - latest[i] > .2 ? 'memory' : 'image'
    // A single frame can guide a fingering, but cannot prove a rapid shift.
    if (note.estimate === 'image' && lastClear[i] - firstClear[i] >= .05) confirmed.add(note)
  })
}

function shapes(group: Note[], tuning: number[], capo: number, frames?: Position[]): Shape[] {
  // Bound the search even on very dense recordings with many overtones.
  const pitches = group.sort((a, b) => b.velocity - a.velocity)
    .slice(0, 8).sort((a, b) => b.midi - a.midi)
  const options = pitches.map(note => tuning.flatMap((open, string) => {
    const fret = note.midi - open - capo
    return fret >= 0 && fret + capo <= LAST_FRET ? [{ ...note, string, fret }] : []
  }))
  const guide = new Map<TabNote, number>()
  const confirmed = new Set<TabNote>()
  const fixed = options.every(choices => choices.length === 1)
  if (frames) for (const choices of options) weighPositions(choices, frames, capo, guide, confirmed)

  const result: Shape[] = []
  const selected: TabNote[] = []
  let bestSize = 0
  // Higher pitches go on higher strings. Prefer a complete chord, and only
  // if necessary compare partial voicings by confidence and reach.
  function visit(index: number, next: number, low: number, high: number, lost: number) {
    if (selected.length + Math.min(options.length - index, tuning.length - next) < bestSize) return
    if (index === options.length) {
      if (!selected.length || fingers(selected) > 4) return
      if (selected.length > bestSize) {
        bestSize = selected.length
        result.length = 0
      }
      const gaps = selected.at(-1)!.string - selected[0].string + 1 - selected.length
      const openBends = selected.filter(n => n.technique === 'bend' && !n.fret).length
      const bonus = frames ? selected.reduce((sum, n) => sum + (guide.get(n) ?? 0), 0) : 0
      const cost = lost * 6 + high * FRET_COST + (high - low) ** 2 * 0.12 + gaps * 0.1 + openBends * 3 - bonus
      const from = Math.max(1, Math.min(low, high - 3))
      const to = low || LAST_FRET
      result.push({ notes: selected.slice(), low, high, from, to, cost, ringing: [], fixed,
        confirmed: selected.some(n => confirmed.has(n)), handTime: low ? selected[0].time : -Infinity })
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
  const distance = Math.max(0, previous.from - current.to, current.from - previous.to)
  const handDelay = b.time - previous.handTime
  let movement = 0.45 * distance
  let continuity = Math.max(0, 1 - handDelay / 1.5)
  let cost = 0
  if (previous.notes.length === 1 && current.notes.length === 1) {
    const repeat = a.midi === b.midi
    movement += Math.abs(a.string - b.string) * (repeat ? 2 : 0.09)
    // Discount the low-fret preference when re-picking the same position.
    if (repeat && a.string === b.string && continuity) cost -= b.fret * FRET_COST / 2
    // A neighbouring bend helps locate the solo's register. While the
    // string is bent the hand is still busy, even on a long sustain.
    if (!repeat && (a.technique === 'bend' || b.technique === 'bend')) {
      continuity = Math.max(0, 1 - Math.max(0, elapsed - a.duration) / 4)
    }
  }
  let sliding = false
  for (const note of current.notes) {
    if (note.fromTime !== undefined && previous.ringing.some(n => links(n, note))) {
      // Even a long intentional slide should beat the shortest hand shift.
      cost -= note.technique === 'slide' ? 5 : 2
      if (note.technique === 'slide') sliding = true
    }
  }
  // Peak travel matters: two moderate moves are easier than one sudden
  // leap of the same total length. Allow slides and clear changes on film.
  const verified = current.confirmed && (previous.confirmed || previous.fixed) ||
    previous.confirmed && current.fixed
  if (sliding || (verified && distance >= LARGE_SHIFT - 3)) {
    movement = Math.min(movement, 1.5)
  } else if (distance > 5) {
    cost += .08 * (distance - 5) ** 2 * Math.max(0, 1 - handDelay / (2 * RAPID_SHIFT))
  }
  cost += movement * continuity
  // Avoid cutting off a sustained bass note if another string is available.
  for (const note of previous.ringing) {
    const tail = note.time + note.duration - b.time
    if (tail > 0.05 && releases(note, current) && !current.notes.some(n => n.midi === note.midi)) {
      cost += Math.min(1, tail * 2)
    }
  }
  return cost
}

function placements(sorted: Note[], tuning: number[], capo: number, frames?: Position[]) {
  let previous: Shape[] = []
  let first = 0
  let cursor = 0
  while (cursor < sorted.length) {
    const time = sorted[cursor].time
    const group = new Map<number, Note>()
    while (cursor < sorted.length && sorted[cursor].time <= time + ATTACK_WINDOW) {
      const n = sorted[cursor++]
      const duplicate = group.get(n.midi)
      // Use the strongest amplitude and longest duration, preserving a
      // detected technique even when a louder duplicate lacks it.
      const keep = duplicate && (duplicate.technique && !n.technique ||
        !!duplicate.technique === !!n.technique && duplicate.velocity > n.velocity)
      group.set(n.midi, {
        ...(keep ? duplicate : n), time, midi: n.midi,
        velocity: Math.max(n.velocity, duplicate?.velocity ?? 0),
        duration: Math.max(n.duration + (n.time - time), duplicate?.duration ?? 0),
      })
    }
    const attack = [...group.values()]
    let views: Position[] | undefined
    if (frames) {
      // An occluded attack can become visible during the sustain. Never
      // borrow a later attack's frames, even if their audio tails overlap.
      while (first < frames.length && frames[first].time + HAND_MEMORY <= time) first++
      let end = first
      const release = time + Math.max(.084, ...attack.map(n => n.duration))
      const next = sorted[cursor]?.time ?? Infinity
      while (end < frames.length && frames[end].time < next && frames[end].time <= release) end++
      views = frames.slice(first, end)
    }
    const current: Shape[] = []
    for (const shape of shapes(attack, tuning, capo, views)) {
      // An open string can be played from anywhere. Keep competing hand
      // positions until the next fretted attack can disambiguate them.
      const winners = new Map<number, Shape>()
      for (const candidate of previous) {
        const key = shape.low || time - candidate.handTime >= 1.5 ? 0
          : candidate.from * (LAST_FRET + 1) + candidate.to
        const cost = shape.cost + candidate.cost + transition(candidate, shape)
        if (cost < (winners.get(key)?.cost ?? Infinity)) {
          winners.set(key, { ...shape, cost, previous: candidate })
        }
      }
      if (winners.size) current.push(...winners.values())
      else current.push(shape)
    }
    if (current.length > 16) current.sort((a, b) => a.cost - b.cost).splice(16)
    for (const shape of current) {
      if (shape.previous) {
        if (!shape.low) shape.handTime = shape.previous.handTime
        if (time - shape.previous.handTime < 1.5) {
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
  return path.reverse()
}

// Check the selected path, including jumps over open strings. In a full
// mix, a brief high peak from another instrument can force the entire
// surrounding chord up the neck. Never transpose it to make it fit.
function checkShifts(path: Shape[], guitar: Note[], highestOpen: number, rejected?: Set<TabNote>) {
  const hands = path.filter(s => s.low)
  for (let i = 1; i < hands.length; i++) {
    const a = hands[i - 1], b = hands[i]
    if (b.handTime - a.handTime > RAPID_SHIFT) continue
    const up = a.high < b.low
    const high = up ? b : a
    const distance = high.low - (up ? a : b).high
    if (distance < LARGE_SHIFT || high.confirmed || b.notes.some(n => n.technique === 'slide')) continue
    const peak = high.notes.find(n => n.fret > 0)
    if (!peak || peak.technique || rejected?.has(peak)) continue
    const nearby = guitar.filter(n => n.time <= peak.time + Math.max(.10, peak.duration) &&
      n.time + n.duration >= peak.time - .08)
    if (nearby.some(n => Math.abs(n.midi - peak.midi) <= 1 || n.targetMidi === peak.midi)) continue
    const weak = peak.velocity < .55 && peak.duration <= .35
    const index = up ? i : i - 1
    const before = hands[index - 1], after = hands[index + 1]
    // Require lower notes on both sides and an overlapping, independently
    // detected guitar part. Silence or a missing stem proves nothing.
    if (rejected && weak && high.notes.length === 1 && peak.midi >= highestOpen + 12 && peak.estimate !== 'image' &&
        before && after && peak.time - before.handTime <= RAPID_SHIFT && after.handTime - peak.time <= RAPID_SHIFT &&
        peak.midi >= Math.max(before.notes[0].midi, after.notes[0].midi) + 10 &&
        nearby.some(n => n.time <= peak.time + .10 && n.velocity >= .46 && n.midi <= peak.midi - 12) &&
        !path.some(shape => shape.notes.some(n => n.fromMidi === peak.midi && n.fromTime !== undefined &&
          n.fromTime >= peak.time && n.fromTime <= peak.time + ATTACK_WINDOW))) {
      rejected.add(peak)
    } else if (weak || distance >= 14) peak.review = 'jump'
  }
}

/** Find a low-movement path through successive chord shapes. */
export function toTab(notes: Note[], tuning: number[] = STANDARD, capo = 0,
  positions: Position[] = [], guitar: Note[] = [], isEdited?: (note: TabNote) => boolean): TabNote[] {
  if (![4, 6].includes(tuning.length) || !tuning.every(Number.isInteger)
    || !Number.isInteger(capo) || capo < 0 || capo > LAST_FRET) return []
  const sorted = notes.filter(n => Number.isFinite(n.time) && n.time >= 0
    && Number.isFinite(n.duration) && n.duration > 0 && Number.isFinite(n.velocity)
    && Number.isInteger(n.midi) && tuning.some(t => n.midi >= t + capo && n.midi <= t + LAST_FRET))
    .sort((a, b) => a.time - b.time)
  const frames = positions.length ? positions.filter(p => Number.isFinite(p.time) && p.time >= 0 &&
    p.confidence >= .3 && p.confidence <= 1).map(p => ({
    ...p, points: p.points.filter(([fret, string, score]) => fret > capo && fret <= LAST_FRET + .5 &&
      string >= -1 && string <= 6.25 && score >= .35 && score <= 1),
  })).sort((a, b) => a.time - b.time) : undefined
  let path = placements(sorted, tuning, capo, frames)
  const highestOpen = Math.max(...tuning) + capo
  const rejected = new Set<TabNote>()
  checkShifts(path, guitar, highestOpen, rejected)
  // Separation can finish after the user has corrected a suspect note.
  if (isEdited) for (const note of rejected) if (isEdited(note)) rejected.delete(note)
  if (rejected.size) {
    // Recompute the neighbouring fingerings and ringing strings just once.
    // Newly exposed discontinuities remain visible for manual review.
    const peaks = [...rejected]
    const cleaned = sorted.filter(n => !peaks.some(p => n.midi === p.midi && n.time >= p.time && n.time <= p.time + ATTACK_WINDOW))
    path = placements(cleaned, tuning, capo, frames)
    checkShifts(path, guitar, highestOpen)
  }
  const strings: (TabNote | undefined)[] = []
  return path.flatMap(shape => {
    const time = shape.notes[0].time
    for (const n of shape.previous?.ringing ?? []) {
      if (n.time + n.duration > time && !shape.ringing.includes(n)) n.duration = time - n.time
    }
    for (const note of shape.notes) {
      const source = strings[note.string]
      if (note.technique === 'bend' && !note.fret) {
        delete note.technique
        delete note.targetMidi
        delete note.bendStartTime
        delete note.bendEndTime
        delete note.releaseStartTime
        delete note.releaseEndTime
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
