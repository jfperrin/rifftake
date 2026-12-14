import { useEffect, useMemo, useRef, useState } from 'react'
import { analyze, type Stage } from './api'
import { toTab, type TabNote } from './fingering'
import { leadNotes, normalizeBends } from './lead'
import { fillMissing, tabPositions } from './guide'
import { tunings, type Score, type Track } from './music'
import { onlyPassages, suggestPassages, type Part, type Passage } from './passages'
import { restrictPitch } from './pitch'
import demoNotes from './demo-notes.json'

export const parts = { mix: 'Mix complet', guitar: 'Toutes les guitares', lead: 'Guitare solo', visual: 'Tab de la vidéo' }

// Manually checked cue points for this particular live performance only.
// Notes are still computed from the actual separated audio on every new import.
const live = 'LTseTg48568'
const solos = [{ start: 133, end: 164.5 }, { start: 276.5, end: 525 }]

type Analysis = Score & { id: string }
type Config = { part: Part; ranges?: Passage[] }
function preferences(track: Track): Config {
  if (track.kind !== 'youtube') return { part: 'mix' }
  const id = track.videoId
  let stored: Config | undefined
  try { stored = JSON.parse(localStorage.getItem('riffline.' + id) || 'null') } catch { /* private browsing */ }
  const query = new URLSearchParams(location.search)
  const requested = query.get('v') === id ? query.get('piste') : null
  const part = requested || stored?.part || (id === live ? 'lead' : id === 'E_zUdhx5Ibk' ? 'visual' : 'mix')
  return { part: Object.hasOwn(parts, part) ? part as Part : 'mix', ranges: stored?.ranges }
}

export function useParts(track: Track, tuning: number, capo: number, savedEdits?: Record<string, TabNote>) {
  const [initial] = useState(() => preferences(track))
  const [part, setPart] = useState<Part>('mix')
  const [isolated, setIsolated] = useState<Analysis>()
  const [visual, setVisual] = useState<Analysis>()
  const [guided, setGuided] = useState(false)
  const [locating, setLocating] = useState(false)
  const [requested, setRequested] = useState<Part>(initial.part)
  const [custom, setCustom] = useState(initial.ranges)
  const [stage, progress] = useState<Stage>()
  const [error, fail] = useState('')
  const pending = useRef<AbortController | null>(null)
  const separating = useRef(false)
  const destination = useRef<Part>(initial.part)
  const melody = useMemo(() => normalizeBends(leadNotes(isolated?.notes ?? [])), [isolated])
  const defaults = useMemo(() => {
    if (track.kind === 'youtube' && track.videoId === live) return solos
    return isolated ? suggestPassages(isolated.notes, melody, track.duration, isolated.waveform) : []
  }, [isolated, melody, track])
  const ranges = custom ?? defaults
  const sourcePitch = part === 'mix' ? track.pitch : part === 'visual' ?
    isolated?.pitch ?? visual?.pitch ?? track.pitch : isolated?.pitch
  const pitch = useMemo(() => part === 'lead' && sourcePitch ? restrictPitch(sourcePitch, ranges) : sourcePitch,
    [part, sourcePitch, ranges])
  const [edits, setEdits] = useState<Record<string, TabNote>>(savedEdits ?? {})
  const guide = useMemo(() => visual?.positions ?? (visual ? tabPositions(visual.notes as TabNote[], capo) : []),
    [visual, capo])
  const notes = useMemo(() => {
    if (track.kind === 'demo' && !tuning && !capo) return demoNotes as TabNote[]
    if (part === 'visual' && visual) {
      if (visual.positions) {
        const source = isolated ? melody : normalizeBends(leadNotes(visual.notes))
        return toTab(source, tunings[tuning].midi, capo, guide)
      }
      return fillMissing(visual.notes as TabNote[], track.notes, tunings[tuning].midi, capo)
    }
    const source = part === 'mix' ? track.notes :
      part === 'lead' ? onlyPassages(melody, ranges) : isolated?.notes ?? []
    return toTab(source, tunings[tuning].midi, capo, guided ? guide : [])
  }, [part, visual, track, melody, ranges, isolated, tuning, capo, guide, guided])

  // The guide may move an attack to a different string. A manual correction
  // still belongs to the same original pitch and time.
  const key = (n: TabNote) => [part, tuning, capo, n.midi, n.time].join(':')
  const edited = useMemo(() => notes.map(n => edits[key(n)] ?? n), [edits, notes, part, tuning, capo])
  // The six-string layout can discard pitches and shorten ringing notes. Keep
  // the source polyphony for chords, but respect manual pitch/mute corrections.
  const harmony = useMemo(() => {
    if (part === 'visual' || track.kind === 'demo') return edited
    if (part === 'lead') return onlyPassages(track.notes, ranges)
    const raw = part === 'mix' ? track.notes : isolated?.notes ?? []
    const corrected = notes.filter((n, i) => n !== edited[i])
    if (!corrected.length) return raw
    return raw.map(n => {
      const original = corrected.find(m => m.midi === n.midi && n.time >= m.time && n.time <= m.time + .04)
      return original ? edits[key(original)] : n
    })
  }, [edited, notes, edits, track, part, ranges, isolated, tuning, capo])

  function remember(next: Part, passages?: Passage[]) {
    if (track.kind !== 'youtube') return
    try {
      localStorage.setItem('riffline.' + track.videoId, JSON.stringify({ part: next, ranges: passages }))
    } catch { /* keep the session usable with storage disabled */ }
  }

  function cancel() {
    pending.current?.abort()
    pending.current = null
    separating.current = false
    setLocating(false)
    progress(undefined)
    setRequested(part)
  }

  async function choose(next: Part, action: 'select' | 'mixer' | 'guide' = 'select') {
    if (action === 'guide' && visual) {
      setGuided(on => !on)
      return
    }
    // The full mix and both guitar views all share the same six stems.
    // Switching between them while Demucs is busy must not restart it.
    destination.current = next
    if (separating.current && next !== 'visual') {
      setRequested(next)
      if (next === 'mix') setPart('mix')
      return
    }
    cancel()
    fail('')
    setRequested(next)
    const source = track.kind === 'youtube' ? track.videoId : track.file
    if (!source) return
    const controller = new AbortController()
    pending.current = controller
    try {
      if (action === 'guide' || (next === 'visual' && !visual)) {
        setLocating(action === 'guide')
        const data = await analyze(source, controller.signal, progress, 'visual')
        if (!controller.signal.aborted) {
          setVisual(data)
          setGuided(true)
        }
      } else if ((action === 'mixer' || next !== 'visual') && !isolated) {
        separating.current = true
        if (next === 'mix') setPart('mix')
        const data = await analyze(source, controller.signal, progress, 'isolate')
        if (!controller.signal.aborted) setIsolated(data)
      }
      if (!controller.signal.aborted) {
        setPart(destination.current)
        remember(destination.current, custom)
      }
    } catch (e) {
      if (controller.signal.aborted) return
      setRequested(part)
      fail(e instanceof Error ? e.message : 'Analyse impossible.')
    } finally {
      if (pending.current === controller) {
        separating.current = false
        pending.current = null
        setLocating(false)
        progress(undefined)
      }
    }
  }

  useEffect(() => {
    if (track.kind !== 'demo') void choose(initial.part)
    return () => { pending.current?.abort() }
  }, [])

  return {
    part, requested, choose, isolated, stage, error, cancel, defaults, ranges,
    neck: !!visual?.positions, guided, locating,
    notes: edited, harmony, pitch, guitarPitch: !!isolated?.pitch && part !== 'mix', fail, edits,
    edit(n: TabNote, changed?: TabNote) {
      const updated = { ...edits }
      const original = notes[edited.indexOf(n)]
      if (!original) return
      const entry = key(original)
      const to = changed ?? original
      if (edited.some(m => m !== n && m.time === to.time && m.string === to.string)) {
        fail('Cette corde est déjà occupée. Déplacez l’autre note avant de réinitialiser celle-ci.')
        return
      }
      if (changed) updated[entry] = changed
      else delete updated[entry]
      setEdits(updated)
    },
    setRanges(passages: Passage[]) {
      setCustom(passages)
      remember('lead', passages)
    },
  }
}
