import { useEffect, useMemo, useRef, useState } from 'react'
import { analyze, type SeparationProgress, type Stage } from './api'
import { toTab, type TabNote } from './fingering'
import { reviewedParts } from './editions'
import { leadNotes, normalizeBends } from './lead'
import { fillMissing, tabPositions } from './guide'
import { bassTuning, tunings, type Score, type Track } from './music'
import { onlyPassages, suggestPassages, type Part, type Passage } from './passages'
import { restrictPitch } from './pitch'
import demoNotes from './demo-notes.json'

export const parts = { guitar: 'Toutes les guitares', lead: 'Guitare solo', bass: 'Basse', piano: 'Piano', visual: 'Tab de la vidéo' }

// Manually checked cue points for this particular live performance only.
// Notes are still computed from the actual separated audio on every new import.
const live = 'LTseTg48568'
const solos = [{ start: 133, end: 164.5 }, { start: 276.5, end: 525 }]

type Analysis = Score & { id: string }
type Config = { part: Part; ranges?: Passage[]; guided?: boolean; edition?: string }
function preferences(track: Track): Config {
  if (track.kind !== 'youtube') return { part: 'guitar' }
  const id = track.videoId
  let stored: Config | undefined
  try { stored = JSON.parse(localStorage.getItem('riffline.' + id) || 'null') } catch { /* private browsing */ }
  const query = new URLSearchParams(location.search)
  const requested = query.get('v') === id ? query.get('piste') : null
  const part = requested || stored?.part || (id === live ? 'lead' : id === 'E_zUdhx5Ibk' ? 'visual' : 'guitar')
  const guided = query.get('v') === id && query.get('cases') === 'video'
  const edition = query.get('v') === id && query.get('relecture') === '1' ? id : undefined
  return { edition, part: Object.hasOwn(parts, part) ? part as Part : 'guitar', ranges: stored?.ranges, guided }
}

export function useParts(track: Track, tuning: number, capo: number, savedEdits?: Record<string, TabNote>) {
  const [initial] = useState(() => preferences(track))
  const [part, setPart] = useState<Part>(initial.part)
  const [isolated, setIsolated] = useState<Analysis>()
  const [visual, setVisual] = useState<Analysis>()
  const [guided, setGuided] = useState(false)
  const [locating, setLocating] = useState(false)
  const [requested, setRequested] = useState<Part>(initial.part)
  const [custom, setCustom] = useState(initial.ranges)
  const [stage, setStage] = useState<Stage>()
  const [detail, setDetail] = useState<SeparationProgress>()
  function progress(next?: Stage, update?: SeparationProgress) {
    setStage(next)
    setDetail(update)
  }
  const [error, fail] = useState('')
  const pending = useRef<AbortController | null>(null)
  const separating = useRef(false)
  const destination = useRef<Part>(initial.part)
  const automatic = useMemo(() => normalizeBends(leadNotes(isolated?.notes ?? [])), [isolated])
  const edition = useMemo(() => initial.edition && isolated
    ? reviewedParts(initial.edition, track.duration, isolated.notes, automatic) : undefined,
    [initial.edition, track.duration, isolated, automatic])
  const melody = edition?.melody ?? automatic
  const guitar = edition?.notes ?? isolated?.notes
  const defaults = useMemo(() => {
    if (track.kind === 'youtube' && track.videoId === live) return solos
    return isolated ? suggestPassages(isolated.notes, melody, track.duration, isolated.waveform) : []
  }, [isolated, melody, track])
  const ranges = custom ?? defaults
  const ready = track.kind === 'demo' || (part === 'visual' ? !!visual && (!visual.positions || !!isolated) : !!isolated)
  const piano = part === 'piano' ? isolated?.piano?.notes : undefined
  const sourcePitch = track.kind === 'demo' ? track.pitch : part === 'piano' ? undefined :
    part === 'bass' ? isolated?.bass?.pitch : isolated?.pitch ?? visual?.pitch
  const pitchSource = part === 'bass' ? 'Basse isolée' : edition && (part === 'guitar' || part === 'lead')
    ? 'Guitares isolées · Version relue' : isolated?.pitch ? 'Guitares isolées' : 'Audio'
  const pitch = useMemo(() => part === 'lead' && sourcePitch ? restrictPitch(sourcePitch, ranges) : sourcePitch,
    [part, sourcePitch, ranges])
  const [edits, setEdits] = useState<Record<string, TabNote>>(savedEdits ?? {})
  const [backup, setBackup] = useState<{ score: string; edits: Record<string, TabNote>; measure: number }>()
  const scoreKey = [part, tuning, capo].join(':')
  // Identify edits by pitch and attack, even if the guide changes strings.
  const key = (n: TabNote) => [part, part === 'bass' ? 0 : tuning, part === 'bass' ? 0 : capo, n.midi, n.time].join(':')
  const guide = useMemo(() => visual?.positions ?? (visual ? tabPositions(visual.notes as TabNote[], capo) : []),
    [visual, capo])
  const notes = useMemo(() => {
    if (track.kind === 'demo' && !tuning && !capo) return demoNotes as TabNote[]
    if (part === 'piano') return []
    if (part === 'bass') return toTab(isolated?.bass?.notes ?? [], bassTuning.midi)
    if (part === 'visual' && visual) {
      if (visual.positions) return toTab(automatic, tunings[tuning].midi, capo, guide)
      return fillMissing(visual.notes as TabNote[], isolated?.notes ?? track.notes, tunings[tuning].midi, capo)
    }
    const source = track.kind === 'demo' ? track.notes :
      part === 'lead' ? onlyPassages(melody, ranges) : guitar ?? []
    return toTab(source, tunings[tuning].midi, capo, guided ? guide : [])
  }, [part, visual, track, automatic, melody, ranges, isolated, guitar, tuning, capo, guide, guided])

  const edited = useMemo(() => notes.map(n => edits[key(n)] ?? n), [edits, notes, part, tuning, capo])
  // The six-string layout can discard pitches and shorten ringing notes. Keep
  // the source polyphony for chords, but respect manual pitch/mute corrections.
  const harmony = useMemo(() => {
    if (part === 'visual' || track.kind === 'demo') return edited
    if (part === 'lead') return onlyPassages(track.notes, ranges)
    if (part === 'bass') return track.notes
    if (part === 'piano') return isolated?.piano?.notes ?? []
    const raw = guitar ?? []
    const corrected = notes.filter((n, i) => n !== edited[i])
    if (!corrected.length) return raw
    return raw.map(n => {
      const original = corrected.find(m => m.midi === n.midi && n.time >= m.time && n.time <= m.time + .04)
      return original ? edits[key(original)] : n
    })
  }, [edited, notes, edits, track, part, ranges, isolated, guitar, tuning, capo])

  function remember(next: Part, passages?: Passage[]) {
    if (track.kind !== 'youtube') return
    try {
      const url = new URL(location.href)
      if (url.searchParams.get('v') === track.videoId) {
        url.searchParams.set('piste', next)
        history.replaceState(null, '', url.href)
      }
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
    // All instrumental scores share the same six stems.
    // Switching between them while Demucs is busy must not restart it.
    destination.current = next
    if (separating.current && next !== 'visual') {
      setRequested(next)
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
      let scan = visual
      if (action === 'guide' || (next === 'visual' && !scan)) {
        setLocating(action === 'guide')
        scan = await analyze(source, controller.signal, progress, 'visual')
        if (controller.signal.aborted) return
        setVisual(scan)
        setGuided(true)
      }
      // Hand positions constrain the fret but only the isolated guitar
      // determines the pitch. A printed tab supplies both by itself.
      if (!isolated && (action === 'mixer' || next !== 'visual' || scan?.positions)) {
        separating.current = true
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

  // A shared link can open the same track with the hand guide enabled.
  // Wait for separation so a visual scan never cancels the guitar job.
  useEffect(() => {
    if (initial.guided && isolated && !visual && (part === 'guitar' || part === 'lead')) void choose(part, 'guide')
  }, [isolated])

  return {
    part, requested, choose, isolated, stage, detail, error, cancel, defaults, ranges,
    neck: !!visual?.positions, guided: guided && (part === 'lead' || part === 'guitar'), locating, ready, piano,
    missingStem: !!isolated && (part === 'bass' || part === 'piano') && !isolated[part],
    notes: edited, harmony, pitch, pitchSource, fail, edits,
    applyReview(measure: number, changes: { before: TabNote; after: TabNote }[]) {
      const updated = { ...edits }
      for (const { before, after } of changes) {
        const original = notes[edited.indexOf(before)]
        if (!original) throw new Error('La tablature a changé. Préparez à nouveau cette mesure.')
        updated[key(original)] = after
      }
      setBackup({ score: scoreKey, edits, measure })
      setEdits(updated)
    },
    undoReview: backup?.score === scoreKey ? {
      measure: backup.measure,
      restore() { setEdits(backup.edits); setBackup(undefined) },
    } : undefined,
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
      setBackup(undefined)
      setEdits(updated)
    },
    setRanges(passages: Passage[]) {
      setCustom(passages)
      remember('lead', passages)
    },
  }
}
