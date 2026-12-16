import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Download, LoaderCircle } from 'lucide-react'
import { request } from './api'
import { readReview } from './review'
import type { TabNote } from './fingering'
import { clock, techniques, type Track } from './music'
import { bendAmount } from './notation'
import type { Chord } from './chords'

type Preview = {
  token: string; reference: string; direct: boolean; local: boolean; audio: string
  frames: { time: number; url: string }[]
  reply?: unknown
}
type Result = ReturnType<typeof readReview>
type Props = {
  track: Track; job: string; initial: number; part: 'lead' | 'guitar'
  notes: TabNote[]; bars: TabNote[][]; seconds: number; tuning: number[]; capo: number; chords: Chord[]
  apply: (measure: number, changes: Result['changes']) => void
}

function describe(note: TabNote) {
  const technique = note.technique && techniques[note.technique]
  return ['Corde ' + (note.string + 1), 'case ' + note.fret, technique, bendAmount(note),
    note.releaseEndTime !== undefined && 'relâché'].filter(Boolean).join(' · ')
}

// Only send musical data, without the file name, URL or the rest of the track.
function serialize(n: TabNote) {
  return {
    time: n.time, duration: n.duration, midi: n.midi, string: n.string + 1, fret: n.fret, muted: n.muted,
    gesture: n.releaseEndTime !== undefined ? 'release' : n.technique ?? 'none',
    targetMidi: n.targetMidi, bendStartTime: n.bendStartTime, bendEndTime: n.bendEndTime,
    releaseStartTime: n.releaseStartTime, releaseEndTime: n.releaseEndTime, review: n.review, estimate: n.estimate,
  }
}

export function GuitarReview({ track, job, initial, part, notes, bars, seconds, tuning, capo, chords, apply }: Props) {
  const [measure, setMeasure] = useState(String(initial))
  const [images, includeImages] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, fail] = useState('')
  const [apiError, report] = useState('')
  const [preview, show] = useState<Preview>()
  const [raw, setRaw] = useState('')
  const [result, compare] = useState<Result>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const index = Number(measure) - 1
  const bar = bars[index]
  const start = index * seconds
  const end = start + seconds
  const endpoint = '/api/jobs/' + encodeURIComponent(job) + '/review'
  const path = endpoint + '/' + preview?.token

  function reset() {
    show(undefined)
    setRaw('')
    fail('')
    report('')
    compare(undefined)
  }

  function verify(text: string, reference: string) {
    fail('')
    try {
      compare(readReview(text, reference, bar, notes, tuning, capo))
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Réponse illisible.')
    }
  }

  async function run(status: string, task: (signal: AbortSignal) => Promise<void>) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(status)
    fail('')
    try {
      await task(controller.signal)
    } catch (e) {
      if (!controller.signal.aborted) fail(e instanceof Error ? e.message : 'Vérification impossible.')
    } finally {
      pending.current = null
      setBusy('')
    }
  }

  function prepare() {
    const form = new FormData()
    const previous = notes.filter(n => n.time >= start - 1.5 && n.time < start).slice(-8)
    const following = notes.filter(n => n.time >= end && n.time < end + .85).slice(0, 8)
    form.append('passage', JSON.stringify({
      measure: index + 1, part, seconds, tuning, capo, images, notes: bar.map(serialize),
      context: [...previous, ...following].map(serialize),
      chords: chords.filter(c => c.time < end && c.end > start).slice(0, 32).map(({ time, name }) => ({ time, name })),
    }))
    if (images && track.file) form.append('video', track.file)
    void run(images ? 'Préparation du son et des images…' : 'Préparation du son…', async signal => {
      const data = await request<Preview>(endpoint, signal, { method: 'POST', body: form })
      show(data)
      if (data.reply) verify(JSON.stringify(data.reply), data.reference)
    })
  }

  function ask() {
    if (!preview?.direct) return
    report('')
    void run('Astra vérifie la mesure…', async signal => {
      try {
        const reply = await request(path + '/astra', signal, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Riffline-Confirm': 'gpt-6.3-astra' }, body: '{}',
        })
        verify(JSON.stringify(reply), preview.reference)
      } catch (e) {
        if (!signal.aborted) report(e instanceof Error ? e.message : 'Vérification impossible.')
      }
    })
  }

  return <div className="guitar-review">
    <div className="review-measure">
      <label>Mesure
        <input aria-label="Mesure à vérifier" className="mono" type="number" min={1} max={bars.length}
          value={measure} disabled={!!busy} onChange={e => { setMeasure(e.target.value); reset() }} />
      </label>
      <span>{bar ? clock(start) + ' · ' + bar.length + (bar.length > 1 ? ' notes' : ' note') : '1 à ' + bars.length}</span>
      {preview && <button disabled={!!busy} onClick={reset}>Modifier</button>}
    </div>
    {!preview ? <>
      <p>Riffline prépare la guitare isolée, la courbe de hauteur, les notes et les accords estimés. L’extrait se prolonge après la mesure pour entendre la fin des bends.</p>
      {track.kind !== 'audio' && <label className="review-images">
        <input type="checkbox" checked={images} disabled={!!busy} onChange={e => includeImages(e.target.checked)} />
        Joindre jusqu’à 6 images de la vidéo
      </label>}
      {images && <p>{track.kind === 'youtube' ? 'Riffline récupère la vidéo sur YouTube pour extraire ces images.' :
        'Riffline relit le fichier sur le serveur local pour extraire ces images.'} Vérifiez que vous avez le droit de les partager.</p>}
      <p>{bar && !bar.length ? 'Aucune note à vérifier ici. Choisissez une mesure jouée.' :
        'La préparation reste sur le serveur Riffline. Aucun envoi à OpenAI à cette étape.'}</p>
      {!busy && <button className="primary" disabled={!bar?.length} onClick={prepare}>Préparer l’extrait<ArrowRight /></button>}
    </> : <>
      <audio controls preload="metadata" aria-label="Extrait de guitare isolée" src={preview.audio} />
      {preview.frames.length > 0 && <div className="review-frames">
        {preview.frames.map(frame => <img key={frame.time} alt={'Vidéo à ' + frame.time + ' s'} src={frame.url} />)}
      </div>}
      {images && !preview.frames.length && <p role="status">Images indisponibles. L’extrait contient seulement le son et les données de la partition.</p>}
      {result ? <div className="review-result">
        <p>{result.summary}</p>
        {result.changes.map(({ before, after, reason }) => <div key={bar.indexOf(before)}>
          <strong>Note {bar.indexOf(before) + 1} · {clock(before.time)}</strong>
          <span>{describe(before)}</span>
          <span><ArrowRight />{describe(after)}</span>
          <p>{reason}</p>
        </div>)}
        {result.changes.length ? <>
          <p>Les corrections restent dans cette session et figurent dans l’export.</p>
          <button className="primary" onClick={() => {
            try { apply(index + 1, result.changes) }
            catch (e) { fail(e instanceof Error ? e.message : 'Correction impossible.') }
          }}>Appliquer {result.changes.length === 1 ? 'la correction' : 'les corrections'}</button>
        </> : <strong>Aucune correction proposée.</strong>}
        {raw && <button className="review-back" onClick={() => compare(undefined)}>Revoir la réponse</button>}
      </div> : !busy && <>
        {preview.direct ? <>
          <p>Envoi à GPT-6.3 Astra de l’extrait, de la tablature, des accords, de la courbe{preview.frames.length ? ' et des images ci-dessus' : ''}. L’API OpenAI est facturée séparément. Vous validerez les changements avant leur application.</p>
          {apiError && <p role="alert">{apiError}{/crédit|solde|plafond|quota/i.test(apiError) &&
            <> <a href="https://platform.openai.com/settings/organization/billing/overview" target="_blank" rel="noreferrer">Vérifier la facturation API</a></>}</p>}
          <button className="primary" onClick={ask}>Envoyer à Astra · API payante<ArrowRight /></button>
        </> : <p>{preview.local ? <>Pour l’envoi direct, lancez <code>npm run astra:key</code> sur le serveur puis préparez à nouveau l’extrait.</> :
          <>L’envoi direct est réservé au poste hôte sur <code>127.0.0.1:5173</code>. Vous pouvez utiliser le ZIP depuis ce navigateur.</>}</p>}
        <details open={!preview.direct || !!apiError}>
          <summary>Utiliser ChatGPT avec le ZIP</summary>
          <a className="btn" href={path + '.zip'} download><Download />Télécharger la mesure {measure}</a>
          <p>Décompressez le ZIP. Joignez tous les fichiers à <a href="https://chatgpt.com/" rel="noreferrer" target="_blank">ChatGPT</a> avec Astra et demandez « Suis les instructions de consignes.txt ». Collez la réponse ici.</p>
          <textarea aria-label="Réponse JSON de ChatGPT" placeholder="Réponse JSON de ChatGPT" rows={3}
            maxLength={65536} value={raw} onChange={e => { setRaw(e.target.value); fail('') }} />
          <button className="btn" disabled={!raw.trim()} onClick={() => verify(raw, preview.reference)}>Comparer les notes</button>
        </details>
      </>}
    </>}
    {busy && <div role="status"><LoaderCircle className="spin" />{busy}</div>}
    {error && <p role="alert">{error}</p>}
  </div>
}
