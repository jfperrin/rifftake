import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Download, Minus, Music2, Pencil, Plus, SlidersHorizontal } from 'lucide-react'
import type { Chord } from './chords'
import type { Note, TabNote } from './fingering'
import { bassTuning, chordColumn, clock, exportText, fretText, label, layoutBar, techniques, tunings } from './music'
import type { Part, Passage } from './passages'
import { bendAmount, notation } from './notation'
import { Gesture, GestureLegend } from './Gesture'
import { PianoRoll } from './PianoRoll'
import { exportPiano, pianoPage } from './piano'
import { pitchName, type Pitch } from './pitch'
import { PitchCurve } from './PitchCurve'
import { LyricsLine, LyricsToggle, type Lyrics } from './Lyrics'

export type Options = {
  tuning: number; capo: number; beats: number; bpm: number; offset: number
}

type TabProps = {
  title: string; bars: TabNote[][]; chords: Chord[]; prefs: Options; time: number
  seek: (time: number) => void; settings: () => void; setOffset: (ms: number) => void
  part: Part; ranges: Passage[]; edit: (note: TabNote) => void
  pitch?: Pitch; pitchSource: string; piano?: Note[]; lyrics?: Lyrics
  review?: (measure: number) => void; undo?: { measure: number; restore: () => void }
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

export function Tablature({ title, bars, chords, prefs, time, seek, settings, setOffset, part, ranges, edit, pitch, pitchSource, piano, lyrics, review, undo }: TabProps) {
  const keyboard = part === 'piano'
  const { midi, name } = part === 'bass' ? bassTuning : tunings[prefs.tuning]
  const { beats, bpm, capo, offset } = prefs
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
  const roll = useMemo(() => keyboard ? pianoPage(piano ?? [], page * seconds, end * seconds) : undefined,
    [piano, keyboard, page, end, seconds])
  const empty = keyboard ? !piano?.length : bars.every(notes => !notes.length)
  const sounding = roll?.blocks.filter(({ note }) => note.time <= time && time < note.time + note.duration)
    .map(({ note }) => pitchName(note.midi)).join(' · ')
  const hasGestures = useMemo(() => bars.some(bar => bar.some(n => n.technique)), [bars])
  const bends = useMemo(() => bars.flatMap(bar => bar.filter(n => n.technique === 'bend' && !n.muted)), [bars])
  const estimates = useMemo(() => visible.flatMap(bar => bar.notes.filter(n => n.estimate)), [visible])
  const audioOnly = estimates.every(n => n.estimate === 'audio')
  const jumpToCheck = visible.some(bar => bar.notes.some(n => n.review === 'jump'))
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

  return <section className="tablature" data-instrument={part}
    aria-label={keyboard ? 'Grille de piano' : part === 'bass' ? 'Tablature de basse' : 'Tablature de guitare'}>
    <div className="tab-tools">
      <h2>{keyboard ? 'Piano' : 'Tablature'}</h2>
      <button className="config" onClick={settings} title={keyboard || part === 'bass' ? 'Régler le tempo et la synchronisation' : 'Régler l’accordage et la synchronisation'}>
        <SlidersHorizontal /><span>{keyboard ? beats + '/4' : name}{capo > 0 && ' · Capo ' + capo}</span>
      </button>
      {!keyboard && <button className={'pencil' + (correct ? ' on' : '')} title="Corriger une note" aria-pressed={correct}
        onClick={() => setCorrect(!correct)}><Pencil /><span>{correct ? 'Terminer' : 'Corriger'}</span></button>}
      {chords.length > 0 && <label className="chord-menu" title="Aller à un accord estimé">
        <Music2 /><span>Accords</span><ChevronDown />
        <select aria-label="Aller à un accord" value="" onChange={event => jump(+event.target.value)}>
          <option value="" disabled>Accords estimés</option>
          {choices}
        </select>
      </label>}
      {lyrics && <LyricsToggle lyrics={lyrics} />}
      <div className="tab-offset" role="group" aria-label="Décalage de la tablature">
        <span>Décalage</span>
        <div>
          <button title="Avancer la tablature de 50 ms (Maj + ←)" aria-label="Avancer la tablature de 50 ms"
            disabled={offset <= -5000} onClick={() => setOffset(Math.max(-5000, offset - 50))}><Minus /></button>
          <button className="mono" title="Réinitialiser le décalage" onClick={() => setOffset(0)}
            data-adjusted={offset !== 0} aria-live="polite" aria-atomic="true">
            {offset > 0 ? '+' : ''}{offset} ms
          </button>
          <button title="Retarder la tablature de 50 ms (Maj + →)" aria-label="Retarder la tablature de 50 ms"
            disabled={offset >= 5000} onClick={() => setOffset(Math.min(5000, offset + 50))}><Plus /></button>
        </div>
      </div>
      <div className="zoom">
        <button className="icon-btn" title="Zoom arrière" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}><Minus /></button>
        <button title="Réinitialiser le zoom" className="mono" onClick={() => setZoom(1)}>{zooms[zoom]}%</button>
        <button className="icon-btn" title="Zoom avant" disabled={zoom === zooms.length - 1} onClick={() => setZoom(zoom + 1)}><Plus /></button>
      </div>
      <button className="btn export" title={keyboard ? 'Exporter les notes du piano en texte' : 'Exporter la tablature en texte'} disabled={empty}
        onClick={() => piano ? save(title + ' - Piano', exportPiano(title, piano, bpm, beats)) :
          save(title + (part === 'bass' ? ' - Basse' : ''), exportText(title, bars, midi, capo, bpm, beats, chords))}>
        <Download /><span>Exporter</span>
      </button>
    </div>
    {correct && <p className="annotation">Choisissez une note pour modifier sa corde, sa case ou son geste.</p>}
    {undo && <div role="status" className="review-undo">Mesure {undo.measure} corrigée
      <button onClick={undo.restore}>Annuler les corrections</button>
    </div>}
    {!correct && jumpToCheck && <p className="estimate-key"><b>?</b> Grand saut de case à vérifier. Comparez avec la piste isolée ou la vidéo.</p>}
    {!correct && estimates.length > 0 && <p className="estimate-key">
      <i />{audioOnly ? 'Cases estimées par le son · Aucun repère vidéo fiable sur ces mesures.' :
        estimates.some(n => n.estimate === 'memory') ? 'Cases estimées · Les dernières positions visibles servent de repère pendant 3 s.' :
          'Cases estimées · Un repère vidéo est disponible sur certaines notes.'}
    </p>}
    {lyrics?.enabled && <LyricsLine lyrics={lyrics} time={Math.round(time * 1e6) / 1e6} offset={offset / 1000} seek={jump} />}
    {pitch && <PitchCurve pitch={pitch} source={pitchSource} time={time} width={width} visible={visible}
      review={review && (() => review((current >= page && current < end ? current : page) + 1))}
      seconds={seconds} bends={bends} seek={jump} />}
    <div className={'sheet' + (chords.length ? ' with-chords' : '')}>
      {keyboard ? <div className="piano-gutter" /> : <div className="strings mono">
        {midi.map((n, s) => <span key={s}>{label(n, s)}</span>)}
      </div>}
      <div ref={holder} className="bars" style={roll && { '--keys': roll.keys.length } as React.CSSProperties}>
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
              {!keyboard && midi.map((_, n) => <i className="line" key={n} />)}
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
                  data-tab={fretText(note)} data-estimate={note.estimate} data-review={note.review}
                  title={`Corde ${note.string + 1}, ${position}${gesture} · ${clock(note.time)}` +
                    (origin ? ' · Case estimée d’après ' + origin : '') +
                    (note.review === 'jump' ? ' · Grand saut de case à vérifier' : '')}
                  className={'fret mono' + (struck ? ' struck' : '')}
                  style={{ left: positions.get(note.time)! * 100 + '%', top: 'calc(var(--step) * ' + note.string + ')', fontSize: font }}
                  onClick={e => { e.stopPropagation(); if (correct) edit(note); else jump(note.time) }}>
                  {note.muted ? 'x' : note.fret}{note.label?.endsWith('*') && <sup>*</sup>}
                </button>
              })}
            </div>
          </div>
        })}
        {roll && <PianoRoll roll={roll} time={time} width={width} seek={jump} empty={empty} />}
      </div>
      {quiet ? upcoming ? <button className="empty" onClick={() => jump(upcoming.start)}>Solo suivant · {clock(upcoming.start)} <ChevronRight /></button> :
        <span className="empty">{empty ? 'Aucun solo détecté. Ajustez les passages.' : 'Fin des solos'}</span> :
        empty && part === 'bass' ? <span className="empty">Aucune note de basse jouable en Mi La Ré Sol.</span> :
        empty && !keyboard && <button className="empty" onClick={settings}>Aucune note jouable. Ajustez l’accordage.</button>}
    </div>

    <div className="tab-bottom">
      <div className="pages">
        <button className="icon-btn" title="Page précédente" disabled={page === 0} onClick={() => move(-1)}><ChevronLeft /></button>
        <span>Mesures <strong>{page + 1}{end !== page + 1 && ' – ' + end}</strong> sur {bars.length}</span>
        <button className="icon-btn" title="Page suivante" disabled={end === bars.length} onClick={() => move(1)}><ChevronRight /></button>
      </div>
      {hasGestures && <GestureLegend />}
      {roll && <span className="piano-reading mono">{sounding || 'Piano isolé'}</span>}
      <button className="follow" role="switch" aria-checked={pinned === null}
        onClick={() => setPinned(pinned === null ? page : null)}>
        <span>Défilement auto</span><i />
      </button>
    </div>
  </section>
}
