import { ChevronRight } from 'lucide-react'
import { clock } from './music'
import { pitchName } from './pitch'
import type { pianoPage } from './piano'

type Props = {
  roll: ReturnType<typeof pianoPage>; time: number; width: number; seek: (t: number) => void
  empty: boolean
}

export function PianoRoll({ roll, time, width, seek, empty }: Props) {
  const { keys, blocks, next } = roll
  const pitches = new Set(blocks.map(({ note }) => note.midi))
  const active = new Set(blocks.filter(({ note }) => time >= note.time && time < note.time + note.duration)
    .map(({ note }) => note.midi))
  return <div className="piano-roll">
    {keys.map(midi => <div key={midi} className="piano-lane"
      data-black={[1, 3, 6, 8, 10].includes(midi % 12)} data-c={midi % 12 === 0} data-active={active.has(midi)}>
      <span className="piano-key mono">{(midi % 12 === 0 || keys.length <= 34 && pitches.has(midi)) && pitchName(midi)}</span>
    </div>)}
    {blocks.map(({ note, left, width: length, row, held, continues }) => {
      const name = pitchName(note.midi)
      const title = name + ' · ' + clock(note.time) + ' · ' + note.duration.toFixed(2).replace('.', ',') + ' s'
      return <button key={note.time + ':' + note.midi} className="piano-note mono" data-midi={note.midi}
        data-held={held} data-continues={continues} title={title} aria-label={title}
        aria-current={time >= note.time && time < note.time + note.duration ? 'true' : undefined}
        style={{ left: left * 100 + '%', width: length * 100 + '%', top: row * 100 / keys.length + '%' }}
        onClick={() => seek(note.time)}>
        {length * width > 8 + name.length * 6.5 && keys.length <= 30 && name}
      </button>
    })}
    {!blocks.length && (next
      ? <button className="empty" onClick={() => seek(next.time)}>Prochaine note · {clock(next.time)} <ChevronRight /></button>
      : <span className="empty">{empty ? 'Aucune note de piano détectée.' : 'Fin de la partie de piano'}</span>)}
  </div>
}
