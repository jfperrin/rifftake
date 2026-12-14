import type { Note } from './fingering.ts'

const ATTACK = 0.055
const PHRASE = 1.6
const ENTRY_COST = 0.12
const OPEN_G = 55

type MeasuredBend = Note & { targetMidi: number; bendEndTime: number }
function measuredBend(n: Note): n is MeasuredBend {
  return n.technique === 'bend' && (n.confidence ?? 0) >= .75 &&
    n.targetMidi !== undefined && n.targetMidi > n.midi && n.targetMidi <= n.midi + 4 &&
    n.bendEndTime !== undefined && n.bendEndTime > n.time && n.bendEndTime - n.time <= 2.1
}

// When two pitch bins fire in the very same attack, the louder landing
// would otherwise compete with the acoustically identified starting fret.
function bendAttacks(sorted: Note[]) {
  const targets = new Map<number, MeasuredBend>()
  const departures = new Map<number, MeasuredBend>()
  const result: Note[] = []
  for (const n of sorted) {
    if (n.midi >= OPEN_G && measuredBend(n)) {
      const start = { ...n }
      targets.set(n.targetMidi, start)
      result.push(start)
      continue
    }
    const bend = targets.get(n.midi)
    if (!n.technique && bend && n.time - bend.time < ATTACK && n.time < bend.bendEndTime) {
      bend.duration = Math.max(bend.duration, n.time + n.duration - bend.time)
      bend.velocity = Math.max(bend.velocity, n.velocity)
      departures.set(n.time, bend)
      continue
    }
    // Link a subsequent gesture to the original fret only if this
    // preserves the measured direction of movement.
    const from = n.fromTime !== undefined ? departures.get(n.fromTime) : undefined
    if (from && from.targetMidi === n.fromMidi && (n.midi - from.midi) * (n.midi - from.targetMidi) > 0) {
      result.push({ ...n, fromTime: from.time, fromMidi: from.midi })
    } else result.push(n)
  }
  return result
}

// Basic Pitch's velocity here is mean pitch confidence, not audio volume.
// Estimate the register locally so a solo can move down the neck. Use a
// percentile instead of the highest note, which may be an isolated overtone.
function salience(note: Note, nearby: Note[]) {
  const pitches = nearby.filter(n => n.velocity >= 0.46).map(n => n.midi).sort((a, b) => a - b)
  const register = pitches[Math.floor(pitches.length * 0.7)] ?? note.midi
  let score = (note.velocity - 0.425) * 3 + Math.min(0.09, note.duration - 0.1)
  // A sustained pitch contour can confirm a short, weak attack.
  if (note.technique === 'bend') score += Math.max(0, (note.confidence ?? 0) - 0.6)
  score -= Math.max(0, register - note.midi - 7) * 0.08
  // Notes below the open G are more likely to belong to the rhythm guitar.
  // Leave room for a convincing line descending onto the lower strings.
  score -= Math.max(0, OPEN_G - note.midi) * 0.16 + Math.max(0, 52 - note.midi) * 0.17

  for (const other of nearby) {
    // A clear legato transition also confirms its brief departure note,
    // even if an intermediate fret competes with it on the path.
    if (other.fromTime === note.time && other.fromMidi === note.midi && note.midi >= OPEN_G) {
      score += .25 * (other.confidence ?? 0)
    }
    const sameAttack = Math.abs(other.time - note.time) < ATTACK
    const ringing = other.time < note.time && other.time + other.duration > note.time + 0.1
    if (!sameAttack && !ringing) continue
    // A weak overtone above a stronger, still ringing string.
    const interval = note.midi - other.midi
    const harmonic = [12, 19, 24].includes(Math.abs(interval))
    if (harmonic && interval > 0 && note.velocity < 0.53 && other.velocity > note.velocity + 0.13) return score - 1
    if (sameAttack && interval < -3 && !harmonic && other.velocity >= 0.49 && other.velocity >= note.velocity - 0.17) {
      score -= 0.45
    }
  }
  return score
}

function transition(a: Note, b: Note) {
  const delay = b.time - a.time
  const steps = Math.abs(b.midi - a.midi)
  // Short steps can be bends or legato. Wide leaps need better evidence,
  // particularly if they would interrupt a confident, sustained pitch.
  let cost = Math.min(1.05, Math.max(0, steps - 4) * 0.09)
  if (steps > 0 && steps <= 3) cost -= 0.1
  if (b.fromMidi === a.midi && b.fromTime === a.time) cost -= 0.25 * (b.confidence ?? 0)
  if (a.targetMidi === b.midi && a.bendEndTime !== undefined && b.time <= a.bendEndTime + ATTACK) {
    cost -= 0.25 * (a.confidence ?? 0)
  }
  if (measuredBend(a) && b.time < a.bendEndTime && !b.technique &&
      (b.midi < a.midi || b.midi > a.targetMidi)) cost += .6
  if (a.duration > delay + 0.1 && b.velocity < a.velocity - 0.07) cost += steps > 7 ? 0.95 : 0.35
  if (steps === 0 && delay < 0.13) cost += 0.2
  return cost * (1 - delay / PHRASE) + ENTRY_COST * delay / PHRASE
}

/** Select a monophonic melody from a guitar stem without moving attacks. */
export function leadNotes(notes: Note[]): Note[] {
  const source = bendAttacks(notes.filter(n => n.velocity >= 0.32 && n.velocity <= 1
    && Number.isFinite(n.duration) && n.duration >= 0.045
    && Number.isFinite(n.time) && n.time >= 0 && Number.isInteger(n.midi) && n.midi >= 38 && n.midi <= 88)
    .sort((a, b) => a.time - b.time || Number(measuredBend(b)) - Number(measuredBend(a)) || b.velocity - a.velocity))

  // Each attack can extend any earlier path, skipping backing notes and
  // noise. After a rest only the best preceding path matters.
  const scores: number[] = []
  const previous: number[] = []
  let start = 0
  let stop = 0
  let before = -1
  let best = -1
  for (let i = 0; i < source.length; i++) {
    const current = source[i]
    while (start < i && source[start].time <= current.time - PHRASE) {
      if (scores[start] > (scores[before] ?? 0)) before = start
      start++
    }
    while (stop < source.length && source[stop].time <= current.time + PHRASE) stop++
    let score = (scores[before] ?? 0) - ENTRY_COST
    previous[i] = before
    for (let j = start; j < i; j++) {
      if (current.time - source[j].time < ATTACK) break
      const candidate = scores[j] - transition(source[j], current)
      if (candidate > score) {
        score = candidate
        previous[i] = j
      }
    }
    scores[i] = score + salience(current, source.slice(start, stop))
    if (scores[i] > (scores[best] ?? 0)) best = i
  }

  const path: Note[] = []
  for (let i = best; i !== -1; i = previous[i]) path.push(source[i])
  const result: Note[] = []
  path.reverse()
  for (const [i, note] of path.entries()) {
    // A slide can trigger brief notes at the frets it crosses. Keep both
    // endpoints when those detections lie on the same continuous glide.
    if (note.technique === 'slide' && note.fromTime !== undefined && note.fromMidi !== undefined) {
      const direction = Math.sign(note.midi - note.fromMidi)
      let j = result.length - 1
      while (j >= 0 && result[j].time > note.fromTime) {
        const step = result[j]
        const next = result[j + 1] ?? note
        if (step.technique || note.time - step.time > .45 || step.duration > .2 ||
            (step.midi - note.fromMidi) * direction <= 0 || (next.midi - step.midi) * direction <= 0) break
        j--
      }
      if (result[j]?.time === note.fromTime && result[j].midi === note.fromMidi && j < result.length - 1) {
        result.length = j + 1
        result[j].duration = note.time - result[j].time
      }
    }
    const last = result.at(-1)
    if (last) {
      const delay = note.time - last.time
      const contiguous = delay <= last.duration + 0.025
      const release = measuredBend(last) && note.time >= last.bendEndTime
      if (last.midi === note.midi && contiguous && !note.technique && !release && (delay < 0.11 ||
        (note.velocity < 0.57 && note.velocity <= last.velocity + 0.04))) {
        last.duration = Math.max(last.duration, delay + note.duration)
        continue
      }
      last.duration = Math.min(last.duration, delay)
    }
    const previous = path[i - 1]
    // A weak retrigger may have been folded into the preceding sustain.
    if (last && note.fromTime === previous.time && note.fromMidi === last.midi) {
      result.push({ ...note, fromTime: last.time })
    } else result.push({ ...note })
  }
  return result
}

/** Collapse intermediate semitone detections along a continuous solo bend. */
export function normalizeBends(notes: Note[]): Note[] {
  const result: Note[] = []
  for (const [i, n] of notes.entries()) {
    const last = result.at(-1)
    if (last?.technique === 'bend' && last.bendEndTime !== undefined && last.targetMidi !== undefined &&
        n.time <= last.bendEndTime + ATTACK && n.midi > notes[i - 1].midi && n.midi <= last.targetMidi) {
      const next = notes[i + 1]
      // Do not swallow a landing fret needed for a separate pull-off,
      // hammer-on or slide after the bend.
      const departure = next?.fromTime === n.time && next.fromMidi === n.midi && next.time >= last.bendEndTime
      const articulated = n.technique && (n.technique !== 'bend' || n.time >= last.bendEndTime)
      if (!departure && !articulated) {
        last.duration = Math.max(last.duration, n.time + n.duration - last.time)
        if (n.technique === 'bend' && n.targetMidi && n.bendEndTime) {
          last.targetMidi = Math.max(last.targetMidi, n.targetMidi)
          last.bendEndTime = Math.max(last.bendEndTime, n.bendEndTime)
        }
        continue
      }
    }
    result.push({ ...n })
  }
  // The starting pitch can fade out of its bin before the measured bend
  // or release ends. Sustain the contour up to the next distinct attack.
  for (const [i, n] of result.entries()) {
    if (!measuredBend(n)) continue
    const release = n.releaseEndTime
    const until = release !== undefined && Number.isFinite(release) && release > n.bendEndTime
      ? release : n.bendEndTime
    const end = Math.min(until, result[i + 1]?.time ?? Infinity)
    n.duration = Math.max(n.duration, end - n.time)
  }
  return result
}
