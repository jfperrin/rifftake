import type { Note } from './fingering.ts'
import editions from './editions.json' with { type: 'json' }

type Attack = Pick<Note, 'time' | 'midi'>
type Slide = Attack & { fromTime: number; fromMidi: number }
type Edition = { duration: number; omit: Attack[]; slides: Slide[] }
const scores: Record<string, Edition> = editions

// A reviewed performance is opt-in. Match the exact recording and the
// measured attacks before making any change. Never alter the cached analysis.
export function reviewedParts(id: string, duration: number, notes: Note[], melody: Note[]) {
  const score = scores[id]
  if (!score || Math.abs(duration - score.duration) > .05) return
  const matches = (n: Note, point: Attack) => n.time === point.time && n.midi === point.midi
  const starts = (n: Note, slide: Slide) => n.time === slide.fromTime && n.midi === slide.fromMidi
  if (score.omit.some(point => !notes.some(n => matches(n, point))) ||
    score.slides.some(s => !notes.some(n => starts(n, s)) || !notes.some(n => matches(n, s)))) return

  function revise(source: Note[], solo: boolean) {
    const result = source.filter(n => !score.omit.some(point => matches(n, point)))
    for (const slide of score.slides) {
      const first = result.findIndex(n => starts(n, slide))
      if (first < 0) continue
      const from = result[first]
      const last = result.findIndex(n => matches(n, slide))
      const target = notes.find(n => matches(n, slide))!
      const arrival: Note = { ...target, ...slide, technique: 'slide' }
      // The monophonic reduction folds a bend's destination into its
      // sustain. Split that sustain back at the measured landing time.
      if (last < 0) {
        const remaining = from.time + from.duration - slide.time
        if (!solo || remaining <= 0 || (result[first + 1]?.time ?? Infinity) <= slide.time) continue
        result.splice(first + 1, 0, { ...arrival, duration: remaining })
      } else {
        result[last] = { ...result[last], ...slide, technique: 'slide', confidence: undefined }
      }
      if (from.technique === 'bend') {
        result[first] = { time: from.time, velocity: from.velocity, midi: from.midi,
          duration: Math.min(from.duration, slide.time - from.time) }
      }
    }
    return result
  }
  return { notes: revise(notes, false), melody: revise(melody, true) }
}
