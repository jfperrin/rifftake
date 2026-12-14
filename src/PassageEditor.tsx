import { useState } from 'react'
import { Crosshair, Plus, Trash2 } from 'lucide-react'
import { clock } from './music'
import { parseTime, type Passage } from './passages'

function output(seconds: number) {
  const ticks = Math.round(seconds * 10)
  return clock(ticks / 10) + (ticks % 10 ? '.' + ticks % 10 : '')
}

const asFields = (passages: Passage[]) => passages.map(p => ({ start: output(p.start), end: output(p.end) }))

export function PassageEditor({ value, defaults, duration, time, apply }: {
  value: Passage[]; defaults: Passage[]; duration: number; time: number; apply: (rows: Passage[]) => void
}) {
  const [rows, setRows] = useState(() => asFields(value))
  const [error, fail] = useState('')
  function update(i: number, field: 'start' | 'end', value: string) {
    setRows(rows.map((row, j) => i === j ? { ...row, [field]: value } : row))
    fail('')
  }

  return <form className="ranges" onSubmit={e => {
    e.preventDefault()
    const parsed = rows.map(row => ({ start: parseTime(row.start), end: parseTime(row.end) }))
      .sort((a, b) => a.start - b.start)
    if (parsed.some(p => !(0 <= p.start && p.start < p.end && p.end <= duration + .05))) {
      fail('Vérifiez les temps de début et de fin. Exemple de format 02:13,5.')
      return
    }
    if (parsed.some((p, i) => i > 0 && p.start < parsed[i - 1].end)) {
      fail('Deux passages se chevauchent.')
      return
    }
    apply(parsed.map(p => ({ ...p, end: Math.min(p.end, duration) })))
  }}>
    <p>En mode guitare solo, seules les notes de ces passages sont affichées. Le bouton de visée reprend la position du lecteur.</p>
    <div className="range-list">
      {rows.map((row, i) => <div className="range" key={i}>
        {(['start', 'end'] as const).map(field => <label key={field}>
          {field === 'start' ? 'Début' : 'Fin'} {i + 1}
          <span>
            <input className="mono" required placeholder="00:00" value={row[field]} onChange={e => update(i, field, e.target.value)} />
            <button type="button" className="icon-btn" title={'Placer à ' + output(time)}
              onClick={() => update(i, field, output(time))}><Crosshair /></button>
          </span>
        </label>)}
        <button type="button" className="icon-btn" title={'Supprimer le passage ' + (i + 1)}
          onClick={() => setRows(rows.filter((_, n) => n !== i))}><Trash2 /></button>
      </div>)}
    </div>
    {error && <p role="alert">{error}</p>}
    <button className="btn" type="button" onClick={() => {
      setRows(rows.concat(asFields([{ start: time, end: Math.min(duration, time + 20) }])))
      requestAnimationFrame(() => document.querySelector('.range:last-child input')?.scrollIntoView({ block: 'nearest' }))
    }}><Plus />Ajouter à {clock(time)}</button>
    <div className="settings-actions">
      <button type="button" onClick={() => {setRows(asFields(defaults)); fail('')}}>Réinitialiser</button>
      <button className="primary" type="submit">Appliquer</button>
    </div>
  </form>
}
