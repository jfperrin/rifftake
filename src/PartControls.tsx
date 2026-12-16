import { useEffect, useState } from 'react'
import { ChevronDown, ListMusic, LoaderCircle, ScanLine, X } from 'lucide-react'
import { Mixer, Prepare } from './Mixer'
import { clock, type Track } from './music'
import type { Part } from './passages'
import { parts, type useParts } from './parts'
import type { Player } from './usePlayer'
import type { SeparationProgress, Stage } from './api'

export const stages: Record<Stage, string> = {
  uploading: 'Import du fichier…', queued: 'Préparation de la piste…',
  extracting: 'Extraction du son…', transcribing: 'Transcription des notes…',
  separating: 'Séparation des 6 pistes… Le calcul peut prendre quelques minutes.',
  reading: 'Lecture des cases et du curseur de la vidéo…',
  locating: 'Recherche des positions sur le manche…',
}

function Separation({ detail, cancel }: { detail?: SeparationProgress; cancel: () => void }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const encoding = detail?.encoded !== undefined
  const value = encoding ? detail.encoded : detail?.processed
  const total = encoding ? 7 : detail?.total
  const phase = encoding ? 'Encodage audio' : 'Séparation des 6 pistes'
  return <div className="separating separation-status">
    <div>
      <span role="status">{phase}</span>
      {value !== undefined && total ? <>
        <span className="mono">{encoding ? value + ' / ' + total : clock(value) + ' / ' + clock(total)}</span>
        <progress aria-label={phase} value={value} max={total} />
      </> : <span className="mono" aria-label="Temps écoulé">{clock(elapsed)}</span>}
      <small>La tablature apparaîtra après la transcription. Le calcul peut prendre plusieurs minutes.</small>
    </div>
    <button onClick={cancel}>Annuler</button>
  </div>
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
        {!stage && selection.ready && (part === 'lead' || part === 'guitar') && track.kind !== 'audio' &&
          <button className="modify" aria-pressed={guided} onClick={() => void choose(part, 'guide')}
            title={guided ? 'Revenir aux positions estimées par le son seul' : 'Repérer les cases dans la vidéo sans changer de piste'}>
            <ScanLine />Cases vidéo
          </button>}
      </div>
      {isolated?.stems ? <Mixer key={isolated.id} id={isolated.id} player={player}
        waveforms={isolated.stems} duration={track.duration} expanded={part === 'guitar' && !compact}
        focus={part === 'bass' || part === 'piano' ? part : 'guitar'} /> :
        stage === 'separating' ? <Separation detail={selection.detail} cancel={selection.cancel} /> :
        stage && requested !== 'visual' && !locating ? <div className="separating" role="status">
          <LoaderCircle className="spin" />{stages[stage]}
          <button onClick={selection.cancel}>Annuler</button>
        </div> : !stage && <Prepare onClick={() => void choose(part, 'mixer')} />}
    </section>
    {stage && stage !== 'separating' && (requested === 'visual' || locating) && <div role="status" className="notice"><LoaderCircle className="spin" />{stages[stage]}<button onClick={selection.cancel}>Annuler</button></div>}
    {error && <div role="alert" className="notice error"><span>{error}{selection.ready && ' Piste affichée · ' + parts[part]}</span>
      <button className="icon-btn" title="Fermer" onClick={() => selection.fail('')}><X /></button></div>}
    {selection.missingStem && <div role="status" className="notice">La transcription de la piste {parts[part]} est indisponible. Son enregistrement reste accessible dans le mixeur.</div>}
  </>
}
