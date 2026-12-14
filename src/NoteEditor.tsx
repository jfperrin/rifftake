import { useState } from 'react'
import { clock, label, techniques } from './music'
import type { TabNote, Technique } from './fingering'

export function NoteEditor({ note, tuning, capo, apply, occupied }: {
  note: TabNote; tuning: number[]; capo: number; apply: (next?: TabNote) => void; occupied: number[]
}) {
  const [string, setString] = useState(note.string)
  const [fret, setFret] = useState(String(note.fret))
  const [gesture, setGesture] = useState<string>(note.muted ? 'mute' : note.technique ?? '')
  const descend = gesture === 'down'
  return <form className="settings" onSubmit={event => {
    event.preventDefault()
    const muted = gesture === 'mute'
    const technique = muted || !gesture ? undefined : descend ? 'slide' : gesture as Technique
    const midi = tuning[string] + capo + (muted ? 0 : +fret)
    apply({ time: note.time, duration: note.duration, velocity: note.velocity,
      string, fret: muted ? 0 : +fret, midi, technique, muted,
      fromMidi: technique === 'slide' ? midi + (descend ? 1 : -1) : undefined })
  }}>
    <label>Geste à {clock(note.time)}
      <select value={gesture} onChange={e => setGesture(e.target.value)}>
        <option value="">Aucun</option>
        {Object.entries(techniques).map(([id, name]) => <option key={id} value={id}>{name}{id === 'slide' && ' montant'}</option>)}
        <option value="down">Slide descendant</option>
        <option value="mute">Corde étouffée</option>
      </select>
    </label>
    <label>Corde
      <select value={string} onChange={e => {
        const s = +e.target.value
        setString(s)
        if (gesture !== 'mute') setFret(String(Math.max(0, Math.min(24 - capo, +fret + tuning[string] - tuning[s]))))
      }}>
        {tuning.map((open, i) => <option key={i} disabled={occupied.includes(i)} value={i}>{i + 1} · {label(open, i)}</option>)}
      </select>
    </label>
    <label>Case<input type="number" min="0" max={24 - capo} required value={fret} disabled={gesture === 'mute'} onChange={e => setFret(e.target.value)} /></label>
    <p>Cette correction reste dans la session et sera incluse dans l’export texte.</p>
    <div className="settings-actions">
      <button type="button" onClick={() => apply()}>Réinitialiser</button>
      <button className="primary" type="submit">Appliquer</button>
    </div>
  </form>
}
