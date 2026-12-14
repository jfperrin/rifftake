import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, Minus, Plus, SlidersHorizontal } from 'lucide-react'
import type { TabNote } from './fingering'
import { clock, exportText, label, layoutBar, tunings } from './music'

export type Options = {
  tuning: number; capo: number; beats: number; bpm: number; offset: number
}

type TabProps = {
  title: string; bars: TabNote[][]; prefs: Options; time: number
  seek: (time: number) => void; settings: () => void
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

export function Tablature({ title, bars, prefs, time, seek, settings }: TabProps) {
  const { midi, name } = tunings[prefs.tuning]
  const { beats, bpm, capo } = prefs
  const seconds = beats * 60 / bpm
  const [zoom, setZoom] = useState(1)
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
  const visible = useMemo(() => bars.slice(page, end).map((notes, i) => ({
    index: page + i, notes, ...layoutBar(notes, seconds * (page + i), seconds, Math.max(1, size)),
  })), [bars, page, end, size, seconds])
  const empty = bars.every(notes => !notes.length)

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
        <SlidersHorizontal />{name}{capo > 0 && ' · Capo ' + capo}
      </button>
      <div className="zoom">
        <button className="icon-btn" title="Zoom arrière" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}><Minus /></button>
        <button title="Réinitialiser le zoom" className="mono" onClick={() => setZoom(1)}>{zooms[zoom]}%</button>
        <button className="icon-btn" title="Zoom avant" disabled={zoom === zooms.length - 1} onClick={() => setZoom(zoom + 1)}><Plus /></button>
      </div>
      <button className="btn export" title="Exporter la tablature en texte" disabled={empty}
        onClick={() => save(title, exportText(title, bars, midi, capo, bpm, beats))}>
        <Download /><span>Exporter</span>
      </button>
    </div>

    <div className="sheet">
      <div className="strings mono">
        {midi.map((n, s) => <span key={s}>{label(n, s)}</span>)}
      </div>
      <div ref={holder} className="bars">
        {visible.map(({ notes, index, positions, xAt, timeAt }) => {
          const active = current === index && time >= 0
          const density = (size - 28) / Math.max(1, positions.size - 1)
          const font = Math.max(9, Math.min(21, 16 + zoom, density / 1.65))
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
              {notes.map(note => {
                const struck = time >= note.time - 0.02 && time < note.time + note.duration
                return <button key={note.time + ':' + note.string}
                  title={`Corde ${note.string + 1}, case ${note.fret} · ${clock(note.time)}`}
                  className={'fret mono' + (struck ? ' struck' : '')}
                  style={{ left: positions.get(note.time)! * 100 + '%', top: note.string * 20 + '%', fontSize: font }}
                  onClick={e => { e.stopPropagation(); jump(note.time) }}>{note.fret}</button>
              })}
            </div>
          </div>
        })}
      </div>
      {empty && <button className="empty" onClick={settings}>Aucune note jouable. Ajustez l’accordage.</button>}
    </div>

    <div className="tab-bottom">
      <div className="pages">
        <button className="icon-btn" title="Page précédente" disabled={page === 0} onClick={() => move(-1)}><ChevronLeft /></button>
        <span>Mesures <strong>{page + 1}{end !== page + 1 && ' – ' + end}</strong> sur {bars.length}</span>
        <button className="icon-btn" title="Page suivante" disabled={end === bars.length} onClick={() => move(1)}><ChevronRight /></button>
      </div>
      <button className="follow" role="switch" aria-checked={pinned === null}
        onClick={() => setPinned(pinned === null ? page : null)}>
        <span>Défilement auto</span><i />
      </button>
    </div>
  </section>
}
