import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Download, Minus, Music2, Pencil, Plus, SlidersHorizontal } from 'lucide-react'
import type { Chord } from './chords'
import type { TabNote } from './fingering'
import { chordColumn, clock, exportText, fretText, label, layoutBar, techniques, tunings } from './music'
import type { Part, Passage } from './passages'
import { bendAmount, notation } from './notation'
import { Gesture, GestureLegend } from './Gesture'
import { PitchCurve } from './PitchCurve'
import type { Pitch } from './pitch'

export type Options = {
  tuning: number; capo: number; beats: number; bpm: number; offset: number
}

type TabProps = {
  title: string; bars: TabNote[][]; chords: Chord[]; prefs: Options; time: number
  seek: (time: number) => void; settings: () => void
  part: Part; ranges: Passage[]; edit: (note: TabNote) => void
  pitch?: Pitch; guitarPitch: boolean
}

function save(title: string, text: string) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = title.replace(/[^\p{L}\p{N} _.-]/gu, '_') + '.txt'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

const zooms = [75, 100, 125, 150, 200]

export function Tablature({ title, bars, chords, prefs, time, seek, settings, part, ranges, edit, pitch, guitarPitch }: TabProps) {
  const { midi, name } = tunings[prefs.tuning]
  const { beats, bpm, capo } = prefs
  const seconds = beats * 60 / bpm
  const [zoom, setZoom] = useState(1)
  const [correct, setCorrect] = useState(false)
  const [pinned, setPinned] = useState<number | null>(null)
  const [width, setWidth] = useState(0)
  const holder = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    observer.observe(holder.current!)
    return () => observer.disconnect()
  }, [])

  const count = Math.max(1, Math.min(bars.length, Math.round(width / 255 * 100 / zooms[zoom])))
  const current = Math.min(bars.length - 1, Math.max(0, Math.floor((time + 0.00001) / seconds)))
  const page = Math.floor(Math.min(pinned ?? current, bars.length - 1) / count) * count
  const end = Math.min(bars.length, page + count)
  const size = width / (end - page)
  const visible = useMemo(() => bars.slice(page, end).map((notes, i) => {
    const layout = layoutBar(notes, seconds * (page + i), seconds, Math.max(1, size))
    const density = (size - 34) / Math.max(1, layout.positions.size - 1)
    const font = Math.max(9, Math.min(20, 16 + zoom, density / (notes.some(n => n.technique) ? 2 : 1.65)))
    return { index: page + i, notes, ...layout, font }
  }), [bars, page, end, size, seconds, zoom])
  // Chord names can extend over a bar line. Space them across the entire
  // page so the first attack in each measure stays aligned with its label.
  const labels = useMemo(() => {
    const names = chords.filter(c => c.time < end * seconds &&
      (c.time >= page * seconds || c.end > page * seconds + .15))
    const widths = names.map(c => 12 + c.name.length * 9)
    let remaining = widths.reduce((a, b) => a + b, 0)
    const scale = Math.min(1, width / Math.max(1, remaining))
    let previous = 0
    return names.map((c, i) => {
      const t = Math.max(c.time, page * seconds)
      const column = Math.max(0, Math.min(visible.length - 1, Math.floor(t / seconds) - page))
      const bar = visible[column]
      const target = size * (column + bar.xAt(chordColumn([...bar.positions.keys()], t)))
      const half = scale * widths[i] / 2
      const x = Math.max(previous + half, Math.min(target, width - remaining * scale + half))
      remaining -= widths[i]
      previous = x + half
      return { ...c, index: bar.index, x: x - size * column, scale }
    })
  }, [chords, page, end, seconds, width, visible, size])
  const choices = useMemo(() => chords.map(c =>
    <option key={c.time} value={c.time}>{clock(c.time)} · {c.name}</option>), [chords])
  const marks = useMemo(() => notation(visible.flatMap(({ notes, font, positions }, i) =>
    notes.map(note => ({ note, font, x: (i + positions.get(note.time)!) * size })))), [visible, size])
  const empty = bars.every(notes => !notes.length)
  const hasGestures = useMemo(() => bars.some(bar => bar.some(n => n.technique)), [bars])
  const bends = useMemo(() => bars.flatMap(bar => bar.filter(n => n.technique === 'bend' && !n.muted)), [bars])
  const estimates = useMemo(() => visible.flatMap(bar => bar.notes.filter(n => n.estimate)), [visible])
  const audioOnly = estimates.every(n => n.estimate === 'audio')
  const quiet = part === 'lead' && visible.every(bar => !bar.notes.length) &&
    (empty || !ranges.some(r => r.start < end * seconds && r.end > page * seconds))
  const upcoming = ranges.find(r => r.start >= page * seconds)

  function move(delta: number) {
    const destination = Math.min(bars.length - 1, Math.max(0, page + delta * count))
    if (pinned !== null) setPinned(destination)
    else seek(destination * seconds)
  }
  function jump(t: number) {
    setPinned(null)
    seek(t)
  }

  return <section className="tablature" aria-label="Tablature de guitare">
    <div className="tab-tools">
      <h2>Tablature</h2>
      <button className="config" onClick={settings} title="Régler l’accordage et la synchronisation">
        <SlidersHorizontal /><span>{name}{capo > 0 && ' · Capo ' + capo}</span>
      </button>
      <button className={'pencil' + (correct ? ' on' : '')} title="Corriger une note" aria-pressed={correct}
        onClick={() => setCorrect(!correct)}><Pencil /><span>{correct ? 'Terminer' : 'Corriger'}</span></button>
      {chords.length > 0 && <label className="chord-menu" title="Aller à un accord estimé">
        <Music2 /><span>Accords</span><ChevronDown />
        <select aria-label="Aller à un accord" value="" onChange={event => jump(+event.target.value)}>
          <option value="" disabled>Accords estimés</option>
          {choices}
        </select>
      </label>}
      <div className="zoom">
        <button className="icon-btn" title="Zoom arrière" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}><Minus /></button>
        <button title="Réinitialiser le zoom" className="mono" onClick={() => setZoom(1)}>{zooms[zoom]}%</button>
        <button className="icon-btn" title="Zoom avant" disabled={zoom === zooms.length - 1} onClick={() => setZoom(zoom + 1)}><Plus /></button>
      </div>
      <button className="btn export" title="Exporter la tablature en texte" disabled={empty}
        onClick={() => save(title, exportText(title, bars, midi, capo, bpm, beats, chords))}>
        <Download /><span>Exporter</span>
      </button>
    </div>
    {correct && <p className="annotation">Choisissez une note pour modifier sa corde, sa case ou son geste.</p>}
    {!correct && estimates.length > 0 && <p className="estimate-key">
      <i />{audioOnly ? 'Cases estimées par le son · Aucun repère vidéo fiable sur ces mesures.' :
        estimates.some(n => n.estimate === 'memory') ? 'Cases estimées · Les dernières positions visibles servent de repère pendant 3 s.' :
          'Cases estimées · Un repère vidéo est disponible sur certaines notes.'}
    </p>}
    {pitch && <PitchCurve pitch={pitch} guitar={guitarPitch} time={time} width={width} visible={visible}
      seconds={seconds} bends={bends} seek={jump} />}
    <div className={'sheet' + (chords.length ? ' with-chords' : '')}>
      <div className="strings mono">
        {midi.map((n, s) => <span key={s}>{label(n, s)}</span>)}
      </div>
      <div ref={holder} className="bars">
        {visible.map(({ notes, index, positions, xAt, timeAt, font }) => {
          const active = current === index && time >= 0
          const x = active ? Math.min(100, 100 * xAt(Math.max(index * seconds, time))) : 0
          return <div key={index} data-bar={index + 1} className={'measure' + (active ? ' active' : '')}
            onClick={event => {
              const rect = event.currentTarget.getBoundingClientRect()
              jump(timeAt((event.clientX - rect.x) / rect.width))
            }}>
            <button className="number mono" title={'Mesure ' + (index + 1)} onClick={event => {
              event.stopPropagation()
              jump(index * seconds)
            }}>{String(index + 1).padStart(2, '0')}</button>
            <div className="staff">
              {midi.map((_, n) => <i className="line" key={n} />)}
              {Array.from({ length: beats - 1 }, (_, n) =>
                <i className="beat" key={n} style={{ left: (n + 1) / beats * 100 + '%' }} />)}
              {active && <div className="cursor" style={{ left: x + '%' }} />}
              {labels.filter(c => c.index === index).map(c => <button key={c.time} className="chord" title={'Accord estimé · ' + c.name + ' · ' + clock(c.time)}
                aria-current={time >= c.time && time < c.end ? 'true' : undefined}
                style={{ left: c.x, fontSize: c.scale * 16 }}
                onClick={event => { event.stopPropagation(); jump(c.time) }}>{c.name}</button>)}
              {notes.map(note => {
                const mark = marks.get(note)
                return mark && <Gesture key={note.time + ':' + note.string} mark={mark}
                  string={note.string} x={positions.get(note.time)!} />
              })}
              {notes.map(note => {
                const struck = time >= note.time - 0.02 && time < note.time + note.duration
                const amount = bendAmount(note)
                const gesture = note.technique ? ' · ' + techniques[note.technique] + (amount ? ' ' + amount : '') +
                  (note.releaseEndTime !== undefined ? ' puis relâché' : '') +
                  (note.confidence ? ' (estimation)' : '') : ''
                const position = note.muted ? 'étouffée' : 'case ' + note.fret
                const origin = note.estimate && { image: 'le manche visible', memory: 'la dernière position visible', audio: 'le son' }[note.estimate]
                return <button key={note.time + ':' + note.string}
                  data-tab={fretText(note)} data-estimate={note.estimate}
                  title={`Corde ${note.string + 1}, ${position}${gesture} · ${clock(note.time)}` +
                    (origin ? ' · Case estimée d’après ' + origin : '')}
                  className={'fret mono' + (struck ? ' struck' : '')}
                  style={{ left: positions.get(note.time)! * 100 + '%', top: note.string * 20 + '%', fontSize: font }}
                  onClick={e => { e.stopPropagation(); if (correct) edit(note); else jump(note.time) }}>
                  {note.muted ? 'x' : note.fret}{note.label?.endsWith('*') && <sup>*</sup>}
                </button>
              })}
            </div>
          </div>
        })}
      </div>
      {quiet ? upcoming ? <button className="empty" onClick={() => jump(upcoming.start)}>Solo suivant · {clock(upcoming.start)} <ChevronRight /></button> :
        <span className="empty">{empty ? 'Aucun solo détecté. Ajustez les passages.' : 'Fin des solos'}</span> :
        empty && <button className="empty" onClick={settings}>Aucune note jouable. Ajustez l’accordage.</button>}
    </div>

    <div className="tab-bottom">
      <div className="pages">
        <button className="icon-btn" title="Page précédente" disabled={page === 0} onClick={() => move(-1)}><ChevronLeft /></button>
        <span>Mesures <strong>{page + 1}{end !== page + 1 && ' – ' + end}</strong> sur {bars.length}</span>
        <button className="icon-btn" title="Page suivante" disabled={end === bars.length} onClick={() => move(1)}><ChevronRight /></button>
      </div>
      {hasGestures && <GestureLegend />}
      <button className="follow" role="switch" aria-checked={pinned === null}
        onClick={() => setPinned(pinned === null ? page : null)}>
        <span>Défilement auto</span><i />
      </button>
    </div>
  </section>
}
