import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, CircleHelp, Keyboard, LoaderCircle, Upload, X } from 'lucide-react'
import '@fontsource-variable/manrope'
import '@fontsource-variable/dm-sans'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource/ibm-plex-mono/latin-600.css'
import './style.css'
import { analyze, type Stage } from './api'
import type { TabNote } from './fingering'
import { getBars, label, tunings, youtubeId, type Track } from './music'
import { PartControls, stages } from './PartControls'
import { PassageEditor } from './PassageEditor'
import { NoteEditor } from './NoteEditor'
import { useParts } from './parts'
import { Tablature, type Options } from './Tablature'
import { Transport, Video } from './Player'
import { usePlayer } from './usePlayer'
import demoData from './demo.json'
import demoNotes from './demo-notes.json'

const demo: Track = { ...demoData, kind: 'demo', notes: demoNotes, url: '/shimmer.webm' }

function Modal({ heading, close, children }: { heading: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} onCancel={close} aria-label={heading} onClick={event => {
    if (event.target === event.currentTarget) close()
  }}>
    <div className="dialog-body">
      <div className="dialog-head">
        <h2>{heading}</h2><button className="icon-btn" title="Fermer" onClick={close}><X /></button>
      </div>
      {children}
    </div>
  </dialog>
}

const shortcuts = [
  ['Espace', 'Lire ou mettre en pause'], ['← →', 'Mesure précédente ou suivante'],
  ['L', 'Marquer A, puis B, puis couper la boucle'], ['Début', 'Revenir au début'],
  ['?', 'Ouvrir cette aide'],
]

function Help({ close }: { close: () => void }) {
  return <Modal heading="Prendre en main Riffline" close={close}>
    <p>Collez le lien d’une vidéo YouTube publique ou importez un fichier que vous êtes autorisé à utiliser. Limites de 10 minutes et de 200 Mio.</p>
    <p>Chaque chiffre indique la case à jouer, de la corde aiguë en haut à la plus grave en bas. Le 0 indique une corde à vide. Cliquez sur une note pour placer le lecteur à cet instant.</p>
    <p>Choisissez « Tab de la vidéo » pour lire les six lignes en caractères blancs sur fond noir avec curseur rouge. Les autres pistes estiment le doigté à partir du son.</p>
    <p>« Guitare solo » propose des passages à ajuster. Le volume et le bouton Isoler agissent sur toutes les guitares séparées du mix.</p>
    <p><b>b</b> indique un bend, <b>h</b> un hammer-on, <b>p</b> un pull-off, <b>/</b> et <b>＼</b> un slide. Les gestes déduits du son restent approximatifs. Activez le crayon puis cliquez sur une note pour la corriger.</p>
    <h3><Keyboard /> Raccourcis</h3>
    {shortcuts.map(([key, text]) => <div key={key} className="shortcut"><span>{text}</span><kbd>{key}</kbd></div>)}
    <p className="credits">Démo tirée de <a href="https://www.youtube.com/watch?v=MQPW9yAhIjc" target="_blank" rel="noreferrer">Valhalla Shimmer TEST</a> de Wubaii
      {' '}(<a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">CC BY 3.0</a>). Extrait recadré de 48 secondes, tablature relue. Analyse locale avec Basic Pitch de Spotify.</p>
  </Modal>
}

function Settings({ initial, value, close, apply }: {
  initial: Options; value: Options; close: () => void; apply: (opts: Options) => void
}) {
  const [form, set] = useState(value)
  const [offset, setOffset] = useState(String(value.offset))
  return <Modal heading="Réglages de la tablature" close={close}>
    <form className="settings" onSubmit={e => { e.preventDefault(); apply({ ...form, offset: Number(offset) }); close() }}>
      <label>Accordage
        <select value={form.tuning} onChange={e => set({ ...form, tuning: +e.target.value })}>
          {tunings.map(({ name, midi }, index) => <option value={index} key={name}>
            {name} · {midi.map(label).reverse().join(' ')}
          </option>)}
        </select>
      </label>
      <label>Capodastre<select value={form.capo} onChange={e => set({ ...form, capo: +e.target.value })}>
        {Array.from({ length: 13 }, (_, n) => <option key={n} value={n}>{n ? 'Case ' + n : 'Aucun'}</option>)}
      </select></label>
      <label>Tempo (BPM)<input type="number" min={30} max={250} required value={form.bpm || ''}
        onChange={e => set({ ...form, bpm: +e.target.value })} /></label>
      <label>Mesure<select value={form.beats} onChange={e => set({ ...form, beats: +e.target.value })}>
        {[2, 3, 4, 5, 6, 7].map(n => <option key={n} value={n}>{n}/4</option>)}
      </select></label>
      <label>Décalage des notes (ms)
        <input type="number" min={-5000} max={5000} required value={offset} onChange={e => setOffset(e.target.value)} />
      </label>
      <p>Une valeur positive retarde les notes par rapport à la vidéo. Le tempo change les barres de mesure, sans modifier la vitesse du son.</p>
      <div className="settings-actions">
        <button type="button" onClick={() => { set(initial); setOffset(String(initial.offset)) }}>Réinitialiser</button>
        <button className="primary" type="submit">Appliquer</button>
      </div>
    </form>
  </Modal>
}

function Workspace({ track, busy, onHelp }: { track: Track; busy: boolean; onHelp: () => void }) {
  const player = usePlayer(track, track.kind === 'demo' ? 22.83 : track.start ?? 0)
  const initial = { tuning: 0, beats: 4, capo: 0, bpm: track.bpm, offset: 0 }
  const [prefs, setPrefs] = useState(initial)
  const [settings, configure] = useState(false)
  const [passages, showPassages] = useState(false)
  const [editing, selectNote] = useState<TabNote>()
  const { tuning, capo, beats, bpm, offset } = prefs
  const seconds = beats * 60 / bpm
  const selection = useParts(track, tuning, capo)
  const { notes } = selection
  const bars = useMemo(() => getBars(notes, track.duration, seconds), [notes, track, seconds])
  const time = player.time - offset / 1000
  const seek = (t: number) => player.seek(t + offset / 1000)
  const prev = () => seek((Math.floor((time + 0.02) / seconds) - 1) * seconds)
  const next = () => seek((Math.floor((time + 0.02) / seconds) + 1) * seconds)
  const openSettings = () => configure(true)
  useEffect(() => {
    if (busy) player.pause()
  }, [busy])
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]') ||
        (event.target as Element)?.closest('input,textarea,select,[contenteditable]')) return
      if (event.key === '?' && !busy) onHelp()
      if (!player.ready || busy) return
      switch (event.key) {
        case ' ':
          if ((event.target as Element)?.closest('button:focus-visible')) return
          if (!event.repeat) player.toggle()
          break
        case 'ArrowLeft': prev(); break
        case 'ArrowRight': next(); break
        case 'Home': player.seek(0); break
        case 'l': case 'L': if (!event.repeat) player.markLoop(); break
        default: return
      }
      event.preventDefault()
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  })
  return <>
    <section className="workspace" aria-label="Lecteur synchronisé">
      <Video track={track} player={player} />
      <Transport track={track} player={player} bpm={bpm} beats={beats} settings={openSettings} prev={prev} next={next}
        passages={selection.part === 'lead' ? selection.ranges : undefined} />
    </section>
    {track.kind !== 'demo' && <PartControls track={track} selection={selection} player={player}
      editRanges={() => { player.pause(); showPassages(true) }} time={time} seek={seek} />}
    {!selection.stage && <Tablature key={selection.part} title={track.title} bars={bars} prefs={prefs} time={time}
      seek={seek} settings={openSettings} part={selection.part} ranges={selection.ranges}
      edit={note => { player.pause(); selectNote(note) }} />}
    {passages && <Modal heading="Passages de guitare solo" close={() => showPassages(false)}>
      <PassageEditor value={selection.ranges} defaults={selection.defaults} duration={track.duration}
        time={Math.min(track.duration, Math.max(0, time))}
        apply={ranges => { selection.setRanges(ranges); showPassages(false) }} />
    </Modal>}
    {editing && <Modal heading="Corriger la note" close={() => selectNote(undefined)}>
      <NoteEditor note={editing} tuning={tunings[tuning].midi} capo={capo}
        occupied={notes.filter(n => n !== editing && n.time === editing.time).map(n => n.string)}
        apply={note => { selection.edit(editing, note); selectNote(undefined) }} />
    </Modal>}
    {settings && <Settings value={prefs} initial={initial} apply={setPrefs} close={() => configure(false)} />}
  </>
}

function App() {
  const [track, setTrack] = useState<Track>(demo)
  const [session, setSession] = useState(0)
  const [url, setUrl] = useState('')
  const [help, showHelp] = useState(false)
  const [error, setError] = useState('')
  const [stage, progress] = useState<Stage>()
  const [drag, setDrag] = useState(false)
  const upload = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const link = useRef<HTMLInputElement>(null)

  useEffect(() => () => {
    if (track.kind === 'audio' || track.kind === 'video') URL.revokeObjectURL(track.url)
  }, [track])

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    const video = youtubeId(params.get('v') ?? '')
    if (video) void load(undefined, video, Number(params.get('t')) || 0)
  }, [])

  async function load(file?: File, video?: string, start = 0) {
    if (pending.current) return
    const source = file ?? youtubeId(video ?? url)
    if (!source) {
      setError('Collez un lien YouTube valide, par exemple https://youtu.be/MQPW9yAhIjc.')
      link.current?.focus()
      return
    }
    if (file && file.size > 200 * 1024 ** 2) {
      setError('Le fichier dépasse la limite de 200 Mio.')
      return
    }
    setError('')
    const controller = new AbortController()
    pending.current = controller
    try {
      const result = await analyze(source, controller.signal, progress)
      if (controller.signal.aborted) return
      setSession(id => id + 1)
      if (!video) history.replaceState(null, '', location.pathname)
      if (typeof source === 'string') setTrack({ ...result, kind: 'youtube', videoId: source,
        start: Math.max(0, Math.min(start, result.duration)) })
      else setTrack({
        ...result, file: source, url: URL.createObjectURL(source),
        kind: source.type.startsWith('audio/') || /\.(wav|mp3|ogg|flac|m4a|aac)$/i.test(source.name) ? 'audio' : 'video',
      })
      setUrl('')
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Analyse impossible.')
    } finally {
      if (pending.current === controller) {
        pending.current = null
        progress(undefined)
      }
    }
  }

  function cancel() {
    pending.current?.abort()
    pending.current = null
    progress(undefined)
  }

  return <div className="app" onDragOver={e => {
    if (!stage && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true) }
  }} onDragLeave={e => { if (!e.relatedTarget) setDrag(false) }} onDrop={e => {
    e.preventDefault()
    setDrag(false)
    if (e.dataTransfer.files[0]) void load(e.dataTransfer.files[0])
  }}>
    <header>
      <div className="top">
        <button className="brand" title="Revenir à la démo" onClick={() => {
          cancel(); setError(''); setUrl(''); setTrack(demo); history.replaceState(null, '', location.pathname)
        }}><img width={38} height={35} src="/riff.svg" alt="" />Riffline</button>
        <form className="source" onSubmit={event => { event.preventDefault(); void load() }}>
          <div className="url">
            <svg className="yt" viewBox="0 0 28 20" fill="none" aria-hidden="true">
              <rect x="0" y="0" width="28" height="20" rx="5.6" fill="#ff343e" />
              <path d="M11.5 5.7v8.6l7.2-4.3z" fill="#fff" />
            </svg>
            <input ref={link} aria-label="Lien YouTube" placeholder="Coller un lien YouTube…" value={url}
              spellCheck="false" autoComplete="off" disabled={!!stage} inputMode="url"
              onChange={event => { setUrl(event.target.value); setError('') }} />
            {url && !stage && <button className="icon-btn" type="button" title="Effacer" onClick={() => {
              setUrl(''); setError(''); link.current?.focus()
            }}><X /></button>}
          </div>
          <button disabled={!!stage} type="submit" className="primary">Transcrire <ArrowRight /></button>
        </form>
        <div className="actions">
          <input ref={upload} hidden type="file" accept="audio/*,video/*" onChange={event => {
            if (event.target.files?.[0]) void load(event.target.files[0])
            event.target.value = ''
          }} />
          <button className="import" title="Importer un fichier audio ou vidéo" disabled={!!stage} onClick={() => upload.current?.click()}><Upload />Importer</button>
          <button className="icon-btn" title="Aide et raccourcis" onClick={() => showHelp(true)}><CircleHelp /></button>
        </div>
      </div>
    </header>
    <main>
      {error && <div role="alert" className="notice error"><span>{error}</span><button className="icon-btn" title="Fermer" onClick={() => setError('')}><X /></button></div>}
      {stage && <div role="status" className="notice"><LoaderCircle className="spin" />{stages[stage]}<button onClick={cancel}>Annuler</button></div>}
      <Workspace key={track.kind === 'demo' ? 'demo' : session} track={track} busy={!!stage} onHelp={() => showHelp(true)} />
    </main>
    {help && <Help close={() => showHelp(false)} />}
    {drag && <div className="drop"><Upload />Déposer l’audio ou la vidéo</div>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
