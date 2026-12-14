import { useEffect, useMemo, useRef, useState } from 'react'
import { analyze, type Stage } from './api'
import { toTab, type Note, type TabNote } from './fingering'
import { leadNotes } from './lead'
import { tunings, type Score, type Track } from './music'
import { onlyPassages, suggestPassages, type Part, type Passage } from './passages'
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

function normalizeBends(notes: Note[]) {
  // A continuously rising pitch can be reported as several short MIDI events.
  let bend: Note | undefined
  const result: Note[] = []
  for (const n of notes) {
    if (bend?.bendEndTime && n.time <= bend.bendEndTime + .055 && n.midi >= bend.midi &&
        n.midi <= (bend.targetMidi ?? bend.midi)) {
      bend.duration = Math.max(bend.duration, n.time + n.duration - bend.time)
      continue
    }
    bend = n.technique === 'bend' ? { ...n } : undefined
    result.push(bend ?? n)
  }
  return result
}

export function useParts(track: Track, tuning: number, capo: number) {
  const [initial] = useState(() => preferences(track))
  const [part, setPart] = useState<Part>('mix')
  const [isolated, setIsolated] = useState<Analysis>()
  const [visual, setVisual] = useState<Analysis>()
  const [requested, setRequested] = useState<Part>(initial.part)
  const [custom, setCustom] = useState(initial.ranges)
  const [stage, progress] = useState<Stage>()
  const [error, fail] = useState('')
  const pending = useRef<AbortController | null>(null)
  const melody = useMemo(() => normalizeBends(leadNotes(isolated?.notes ?? [])), [isolated])
  const defaults = useMemo(() => {
    if (track.kind === 'youtube' && track.videoId === live) return solos
    return isolated ? suggestPassages(isolated.notes, melody, track.duration, isolated.waveform) : []
  }, [isolated, melody, track])
  const ranges = custom ?? defaults
  const [edits, setEdits] = useState<Record<string, TabNote>>({})
  const notes = useMemo(() => {
    if (track.kind === 'demo' && !tuning && !capo) return demoNotes as TabNote[]
    if (part === 'visual' && visual) return visual.notes as TabNote[]
    const source = part === 'mix' ? track.notes :
      part === 'lead' ? onlyPassages(melody, ranges) : isolated?.notes ?? []
    return toTab(source, tunings[tuning].midi, capo)
  }, [part, visual, track, melody, ranges, isolated, tuning, capo])

  const key = (n: TabNote) => [part, tuning, capo, n.string, n.time].join(':')
  const edited = useMemo(() => notes.map(n => edits[key(n)] ?? n), [edits, notes, part, tuning, capo])

  function remember(next: Part, passages?: Passage[]) {
    if (track.kind !== 'youtube') return
    try {
      localStorage.setItem('riffline.' + track.videoId, JSON.stringify({ part: next, ranges: passages }))
    } catch { /* keep the session usable with storage disabled */ }
  }

  function cancel() {
    pending.current?.abort()
    pending.current = null
    progress(undefined)
    setRequested(part)
  }

  async function choose(next: Part) {
    cancel()
    fail('')
    setRequested(next)
    const source = track.kind === 'youtube' ? track.videoId : track.file
    if (!source) return
    const controller = new AbortController()
    pending.current = controller
    try {
      if (next === 'visual' && !visual) {
        const data = await analyze(source, controller.signal, progress, 'visual')
        if (!controller.signal.aborted) setVisual(data)
      } else if ((next === 'guitar' || next === 'lead') && !isolated) {
        const data = await analyze(source, controller.signal, progress, 'isolate')
        if (!controller.signal.aborted) setIsolated(data)
      }
      if (!controller.signal.aborted) {
        setPart(next)
        remember(next, custom)
      }
    } catch (e) {
      if (controller.signal.aborted) return
      setRequested(part)
      fail(e instanceof Error ? e.message : 'Analyse impossible.')
    } finally {
      if (pending.current === controller) {
        pending.current = null
        progress(undefined)
      }
    }
  }

  useEffect(() => {
    if (initial.part !== 'mix') void choose(initial.part)
    return () => { pending.current?.abort() }
  }, [])

  return {
    part, requested, choose, isolated, stage, error, cancel, defaults, ranges,
    notes: edited, fail,
    edit(n: TabNote, changed?: TabNote) {
      const updated = { ...edits }
      if (changed) updated[key(n)] = changed
      else delete updated[key(n)]
      setEdits(updated)
    },
    setRanges(passages: Passage[]) {
      setCustom(passages)
      remember('lead', passages)
    },
  }
}
