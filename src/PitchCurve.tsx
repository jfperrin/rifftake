import { useMemo, useState } from 'react'
import { AudioLines, ChevronDown, ScanSearch } from 'lucide-react'
import type { TabNote } from './fingering'
import { clock, type layoutBar } from './music'
import { bendAmount } from './notation'
import { pitchAt, pitchName, pitchPage, type Pitch } from './pitch'

type Props = {
  pitch: Pitch; source: string; time: number; seconds: number; width: number
  visible: (ReturnType<typeof layoutBar> & { index: number })[]
  bends: TabNote[]; seek: (time: number) => void; review?: () => void
}

function stamp(t: number) {
  const ticks = Math.round(t * 100)
  return clock(ticks / 100) + ',' + String(ticks % 100).padStart(2, '0')
}

export function PitchCurve({ pitch, source, time, seconds, width, visible, bends, seek, review }: Props) {
  const [open, setOpen] = useState(true)
  const [hover, setHover] = useState<number>()
  const plot = useMemo(() => pitchPage(pitch, visible, seconds, width, bends), [pitch, visible, seconds, width, bends])
  // A media seek can round a page start down to the nearest microsecond.
  // Use the same boundary tolerance and bar start as the tablature cursor.
  const current = Math.floor((time + .00001) / seconds)
  const active = time >= 0 && current >= visible[0].index && current <= visible.at(-1)!.index
  const height = active && plot.ticks.length ? pitchAt(pitch, time) : undefined
  const head = active ? plot.xAt(Math.max(time, current * seconds)) : undefined
  const inspected = open && hover !== undefined ? plot.timeAt(hover) : active ? time : undefined
  const midi = inspected !== undefined ? pitchAt(pitch, inspected) : undefined
  const cents = midi !== undefined ? Math.round((midi - Math.round(midi)) * 100) : 0
  const bend = inspected !== undefined && midi !== undefined ? plot.bendAt(inspected, midi) : undefined
  const releasing = bend?.releaseStartTime !== undefined && inspected !== undefined && inspected >= bend.releaseStartTime
  return <div className="pitch">
    <div className="pitch-head">
      <button aria-expanded={open} aria-label="Courbe de hauteur" onClick={() => { setOpen(!open); setHover(undefined) }}
        title={open ? 'Masquer la courbe de hauteur' : 'Afficher la courbe de hauteur'}>
        <AudioLines />Hauteur<ChevronDown />
      </button>
      <span className="pitch-source">{source}</span>
      {review && <button className="review-button" aria-label="Affiner avec Astra" title="Affiner avec Astra" onClick={review}>
        <ScanSearch /><span><span>Affiner avec </span>Astra</span>
      </button>}
      {open && inspected !== undefined && <div className="pitch-reading mono">
        {bend && <span className="pitch-bend">{releasing ? 'Relâché' : 'Bend'} {bendAmount(bend)}</span>}
        {midi !== undefined && <strong>{pitchName(midi)}{cents !== 0 && <small>{cents > 0 ? '+' : '−'}{Math.abs(cents)} ¢</small>}</strong>}
        <span>{stamp(inspected)}</span>
      </div>}
    </div>
    {open && width > 0 && <div className="pitch-plot"
      onPointerMove={e => { if (e.pointerType === 'mouse') setHover(e.clientX - e.currentTarget.getBoundingClientRect().left) }}
      onPointerLeave={() => setHover(undefined)}
      onClick={e => seek(plot.timeAt(e.clientX - e.currentTarget.getBoundingClientRect().left))}>
      {plot.ticks.map(m => <span className="pitch-tick mono" key={m} style={{ top: plot.yAt(m) + '%' }}>{pitchName(m)}</span>)}
      <svg viewBox={'0 0 ' + width + ' 100'} preserveAspectRatio="none" aria-hidden="true">
        {visible.map(({index}, i) => <rect key={index} x={i * width / visible.length} y={0} width={width / visible.length} height={100}
          className={index === current ? 'sounding' : ''} />)}
        {plot.ticks.map(m => <line key={m} x1={0} x2={width} y1={plot.yAt(m)} y2={plot.yAt(m)} />)}
        <path d={plot.paths[0]} />
        <path className="pitch-rise" d={plot.paths[1]} />
      </svg>
      {!plot.ticks.length && <span className="pitch-empty">Aucune hauteur nette sur ces mesures</span>}
      {hover !== undefined && <i className="pitch-hover" style={{ left: hover }} />}
      {head !== undefined && <i className="pitch-cursor" style={{ left: head }}>
        {height !== undefined && <b data-midi={height} style={{ top: plot.yAt(height) + '%' }} />}
      </i>}
      <input type="range" min="0" max={width} step="any" value={head ?? 0}
        aria-label={'Hauteur · ' + source + ' · Position dans les mesures'} aria-valuetext={active ? stamp(time) : 'Hors de cette page'}
        onChange={event => seek(plot.timeAt(+event.target.value))} onClick={e => e.stopPropagation()} />
    </div>}
  </div>
}
