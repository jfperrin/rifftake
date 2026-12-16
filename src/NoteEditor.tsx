import { useState } from 'react'
import { clock, label, techniques } from './music'
import type { TabNote, Technique } from './fingering'
import { slideDown } from './notation'

export function NoteEditor({ note, tuning, capo, apply, occupied, previous }: {
  note: TabNote; tuning: number[]; capo: number; apply: (next?: TabNote) => void; occupied: number[]
  previous: TabNote[]
}) {
  const [string, setString] = useState(note.string)
  const [fret, setFret] = useState(String(note.fret))
  const [gesture, setGesture] = useState<string>(note.muted ? 'mute' :
    note.technique === 'bend' && note.releaseEndTime !== undefined ? 'release' :
    note.technique === 'slide' && slideDown(note) ? 'down' : note.technique ?? '')
  const [amount, setAmount] = useState(note.technique === 'bend' && note.targetMidi ?
    note.targetMidi - note.midi : 0)
  const descend = gesture === 'down'
  const release = gesture === 'release'
  return <form className="settings" onSubmit={event => {
    event.preventDefault()
    const muted = gesture === 'mute'
    const technique = muted || !gesture ? undefined : descend ? 'slide' : release ? 'bend' : gesture as Technique
    const midi = tuning[string] + capo + (muted ? 0 : +fret)
    const before = previous.find(n => n.string === string && !n.muted && note.time - n.time <= 1.5)
    const keep = technique === note.technique && string === note.string &&
      (technique !== 'slide' || descend === slideDown(note))
    const forward = keep && note.label && /^\d/.test(note.label)
    // Keep measured timing when moving a bend. For a manually added
    // return, leave enough of the note for the string to come back down.
    const manualReturn = release && note.releaseEndTime === undefined
    apply({ time: note.time, duration: note.duration, velocity: note.velocity,
      ...(technique === 'bend' && {
        bendStartTime: manualReturn ? note.time : note.bendStartTime,
        bendEndTime: manualReturn ? note.time + note.duration * .4 : note.bendEndTime,
        releaseStartTime: release ? note.releaseStartTime ?? note.time + note.duration * .6 : undefined,
        releaseEndTime: release ? note.releaseEndTime ?? note.time + note.duration * .95 : undefined,
      }),
      string, fret: muted ? 0 : +fret, midi, technique, muted,
      label: keep ? note.label?.replace(/\d+/, fret) : undefined,
      targetMidi: technique === 'bend' ? (amount ? midi + amount : undefined) : forward ? note.targetMidi : undefined,
      fromTime: !forward && technique !== 'bend' && technique ? before?.time : undefined,
      fromMidi: technique === 'slide' ? midi + (descend ? 1 : -1) : before?.midi })
  }}>
    <label>Geste à {clock(note.time)}
      <select value={gesture} onChange={e => {
        setGesture(e.target.value)
        if (e.target.value === 'release' && !amount) setAmount(1)
      }}>
        <option value="">Aucun</option>
        {Object.entries(techniques).map(([id, name]) => <option key={id} value={id}>{name}{id === 'slide' && ' montant'}</option>)}
        <option value="release">Bend puis relâché</option>
        <option value="down">Slide descendant</option>
        <option value="mute">Corde étouffée</option>
      </select>
    </label>
    <label>Corde
      <select aria-label="Corde" value={string} onChange={e => {
        const s = +e.target.value
        setString(s)
        if (gesture !== 'mute') setFret(String(Math.max(0, Math.min(24 - capo, +fret + tuning[string] - tuning[s]))))
      }}>
        {tuning.map((open, i) => <option key={i} disabled={occupied.includes(i)} value={i}>{i + 1} · {label(open, i)}</option>)}
      </select>
    </label>
    <label>Case<input type="number" min="0" max={24 - capo} required value={fret} disabled={gesture === 'mute'} onChange={e => setFret(e.target.value)} /></label>
    {(gesture === 'bend' || release) && <label>Amplitude
      <select value={amount} onChange={e => setAmount(+e.target.value)}>
        {['Inconnue', '½ ton', '1 ton', '1½ ton', '2 tons'].map((text, i) => <option key={i} value={i} disabled={release && !i}>{text}</option>)}
      </select>
    </label>}
    <p>Cette correction reste dans la session et sera incluse dans l’export texte.</p>
    <div className="settings-actions">
      <button type="button" onClick={() => apply()}>Réinitialiser</button>
      <button className="primary" type="submit">Appliquer</button>
    </div>
  </form>
}
