import { ChevronDown, ListMusic, LoaderCircle, ScanLine, X } from 'lucide-react'
import { Mixer, Prepare } from './Mixer'
import { clock, type Track } from './music'
import type { Part } from './passages'
import { parts, type useParts } from './parts'
import type { Player } from './usePlayer'
import type { Stage } from './api'

export const stages: Record<Stage, string> = {
  uploading: 'Import du fichier…', queued: 'Préparation de la piste…',
  extracting: 'Extraction du son…', transcribing: 'Transcription des notes…',
  separating: 'Séparation des 6 pistes… Le calcul peut prendre quelques minutes.',
  reading: 'Lecture des cases et du curseur de la vidéo…',
  locating: 'Recherche des positions sur le manche…',
}

export function PartControls({ track, selection, player, compact, editRanges, time, seek }: {
  track: Track; selection: ReturnType<typeof useParts>; player: Player
  compact: boolean
  editRanges: () => void; time: number; seek: (t: number) => void
}) {
  const { requested, part, choose, isolated, ranges, stage, error, guided, locating } = selection
  const current = ranges.findIndex(p => p.start <= time && time < p.end)
  return <>
    <section className="parts" aria-label="Pistes">
      <div className="part-choice">
        <label className="part-select">
          <span>Piste</span>
          <strong>{requested === 'visual' && selection.neck ? 'Manche de la vidéo' : parts[requested]}</strong><ChevronDown />
          <select aria-label="Piste de tablature" value={requested} onChange={event => void choose(event.target.value as Part)}>
            {Object.entries(parts).map(([id, name]) =>
              (id !== 'visual' || track.kind !== 'audio') && <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {!stage && part === 'lead' && <div className="passages">
          {ranges.length <= 2 ? ranges.map(({ start, end }, i) =>
            <button key={i} className={'cue mono' + (i === current ? ' on' : '')}
              disabled={!player.ready} title={'Solo ' + (i + 1) + ' · ' + clock(start) + ' – ' + clock(end)}
              onClick={() => seek(start)}>{clock(start)}</button>) :
            <select aria-label="Aller au passage" value={current} disabled={!player.ready} onChange={event => seek(ranges[+event.target.value].start)}>
              <option value={-1} disabled>{ranges.length} passages</option>
              {ranges.map(({ start, end }, i) => <option key={i} value={i}>{clock(start)} – {clock(end)}</option>)}
            </select>}
          <button className="modify" onClick={editRanges} title="Modifier les passages de guitare solo"><ListMusic />Passages</button>
        </div>}
        {!stage && part !== 'visual' && track.kind !== 'audio' &&
          <button className="modify" aria-pressed={guided} onClick={() => void choose(part, 'guide')}
            title={guided ? 'Revenir aux positions estimées par le son seul' : 'Repérer les cases dans la vidéo sans changer de piste'}>
            <ScanLine />Cases vidéo
          </button>}
      </div>
      {isolated?.stems ? <Mixer key={isolated.id} id={isolated.id} player={player}
        waveforms={isolated.stems} duration={track.duration} expanded={part === 'mix' && !compact} /> :
        stage && requested === 'mix' && !locating ? <div className="separating" role="status">
          <LoaderCircle className="spin" />{stage === 'transcribing' ? 'Transcription des guitares…' : 'Séparation des 6 pistes…'}
          <button onClick={selection.cancel}>Annuler</button>
        </div> : !stage && <Prepare onClick={() => void choose(part, 'mixer')} />}
    </section>
    {stage && (requested !== 'mix' || locating) && <div role="status" className="notice"><LoaderCircle className="spin" />{stages[stage]}<button onClick={selection.cancel}>Annuler</button></div>}
    {error && <div role="alert" className="notice error"><span>{error} Piste affichée · {parts[part]}</span>
      <button className="icon-btn" title="Fermer" onClick={() => selection.fail('')}><X /></button></div>}
  </>
}
