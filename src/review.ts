import type { TabNote, Technique } from './fingering.ts'

type Suggestion = {
  note: number; string: number; fret: number
  gesture: Technique | 'none' | 'release'; semitones: number; reason: string
}
type Change = { before: TabNote; after: TabNote; reason: string }

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k))
}

function integer(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function valid(value: unknown, count: number, capo: number): value is Suggestion {
  if (!fields(value, ['note', 'string', 'fret', 'gesture', 'semitones', 'reason'])) return false
  const { note, string, fret, gesture, semitones, reason } = value
  const bend = gesture === 'bend' || gesture === 'release'
  return integer(note, 1, count) && integer(string, 1, 6) && integer(fret, bend ? 1 : 0, 24 - capo) &&
    (bend || gesture === 'none' || gesture === 'slide' || gesture === 'hammer' || gesture === 'pull') &&
    (bend ? integer(semitones, 1, 4) : semitones === 0) &&
    typeof reason === 'string' && reason.trim().length > 0 && [...reason].length <= 240
}

function correction(before: TabNote, suggestion: Suggestion, tuning: number[], capo: number): TabNote {
  const { time, duration, velocity } = before
  const { fret, gesture, semitones } = suggestion
  const string = suggestion.string - 1
  const midi = tuning[string] + capo + fret
  const after: TabNote = { time, duration, velocity, string, fret, midi }
  if (gesture === 'none') return after
  after.technique = gesture === 'release' ? 'bend' : gesture
  if (after.technique === 'bend') {
    after.targetMidi = midi + semitones
    // Keep the measured contour. When adding a release, leave time for
    // both phases even if the original bend reached its peak very late.
    const addReturn = gesture === 'release' && before.releaseEndTime === undefined
    if (addReturn && (before.bendEndTime ?? Infinity) >= time + duration * .95) {
      after.bendStartTime = time
      after.bendEndTime = time + duration * .4
    } else {
      after.bendStartTime = before.bendStartTime
      after.bendEndTime = before.bendEndTime
    }
    if (gesture === 'release') {
      after.releaseStartTime = before.releaseStartTime ?? Math.max(after.bendEndTime ?? time, time + duration * .6)
      after.releaseEndTime = before.releaseEndTime ?? time + duration * .95
    }
  }
  return after
}

function connect(note: TabNote, source?: TabNote) {
  if (!source || source.muted || note.time - source.time > 1.5) {
    throw new Error('Une liaison nécessite une note précédente sur la même corde.')
  }
  const step = note.fret - source.fret
  const reachable = !note.fret || !source.fret || Math.abs(step) <= 4
  const possible = note.technique === 'slide' ? source.fret && note.fret && step :
    reachable && (note.technique === 'pull' ? step < 0 : step > 0)
  if (!possible) {
    throw new Error('Les cases proposées ne permettent pas cette liaison.')
  }
  note.fromTime = source.time
  note.fromMidi = source.midi
}

/** Validate the entire proposed measure against the displayed score before applying any edits. */
export function readReview(text: string, reference: string, bar: TabNote[], notes: TabNote[], tuning: number[], capo: number) {
  if (text.length > 65536) throw new Error('La réponse est trop longue.')
  let data: unknown
  try {
    data = JSON.parse(text.trim().replace(/^```(?:json)?([\s\S]*)```$/i, '$1'))
  } catch {
    throw new Error('Collez uniquement la réponse JSON de ChatGPT.')
  }
  if (!fields(data, ['reference', 'summary', 'changes']) || typeof data.summary !== 'string' ||
      [...data.summary].length > 600 || !Array.isArray(data.changes) || data.changes.length > 16) {
    throw new Error('Le format de la réponse ne correspond pas à celui demandé.')
  }
  if (data.reference !== reference || tuning.length !== 6) {
    throw new Error('Cette réponse ne correspond pas à la mesure sélectionnée.')
  }

  const proposals = new Map<TabNote, Change>()
  for (const suggestion of data.changes) {
    if (!valid(suggestion, bar.length, capo)) throw new Error('Une correction contient une note, une case ou un geste invalide.')
    const before = bar[suggestion.note - 1]
    if (before.muted || proposals.has(before) || !notes.includes(before)) {
      throw new Error('Une note est étouffée, absente ou corrigée plusieurs fois.')
    }
    proposals.set(before, { before, after: correction(before, suggestion, tuning, capo), reason: suggestion.reason.trim() })
  }

  // Resolve links in playing order, including across bar lines. A proposed
  // chord can exchange strings as long as the final placement is playable.
  const changes: Change[] = []
  const original: TabNote[] = []
  const revised: TabNote[] = []
  for (const before of notes) {
    const change = proposals.get(before)
    const after = change?.after ?? before
    const source = revised[after.string]
    const previous = original[before.string]
    const movedSource = source?.time !== previous?.time || source?.midi !== previous?.midi
    if (source?.time === after.time && (change || movedSource)) {
      throw new Error('Deux notes occupent la même corde au même instant.')
    }
    if (after.technique && after.technique !== 'bend') {
      if (change) connect(after, source)
      else if (movedSource && before.fromTime !== undefined && previous?.time === before.fromTime) {
        throw new Error('La correction supprimerait le départ d’une liaison existante.')
      }
    }
    if (change && (before.string !== after.string || before.fret !== after.fret ||
        before.technique !== after.technique || before.targetMidi !== after.targetMidi ||
        (before.releaseEndTime !== undefined) !== (after.releaseEndTime !== undefined) ||
        (after.fromTime !== undefined && movedSource))) {
      changes.push(change)
    }
    original[before.string] = before
    revised[after.string] = after
  }
  return { summary: data.summary.trim(), changes }
}
