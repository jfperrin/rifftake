import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, CircleHelp, Download, Keyboard, LoaderCircle, Puzzle, Upload, X } from 'lucide-react'
import '@fontsource-variable/manrope'
import '@fontsource-variable/dm-sans'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource/ibm-plex-mono/latin-600.css'
import './style.css'
import { analyze, type Stage } from './api'
import { detectChords } from './chords'
import type { TabNote } from './fingering'
import { bassTuning, getBars, label, riffTakeLink, tunings, youtubeId, type Track } from './music'
import { PartControls, stages } from './PartControls'
import { PassageEditor } from './PassageEditor'
import { NoteEditor } from './NoteEditor'
import { GuitarReview } from './GuitarReview'
import { parts, useParts } from './parts'
import { bendAmount, slideDown } from './notation'
import { Tablature, type Options } from './Tablature'
import { useLyrics } from './Lyrics'
import { Transport, Video } from './Player'
import { usePlayer } from './usePlayer'
import { useExtensionVersion } from './useYouTubeTab'
import demoData from './demo.json'
import demoNotes from './demo-notes.json'
import demoPitch from './demo-pitch.json'

const demo: Track = { ...demoData, kind: 'demo', notes: demoNotes, pitch: demoPitch, url: '/shimmer.webm' }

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
  ['Maj + ← →', 'Avancer ou retarder la tablature de 50 ms'],
  ['L', 'Marquer A, puis B, puis couper la boucle'], ['Début', 'Revenir au début'],
  ['?', 'Ouvrir cette aide'],
]

function Help({ close }: { close: () => void }) {
  return <Modal heading="Prendre en main RiffTake" close={close}>
    <p>Collez le lien d’une vidéo YouTube publique ou importez un fichier que vous êtes autorisé à utiliser. Limites de 15 minutes et de 200 Mio.</p>
    <p>« Vue fractionnée » affiche la vidéo et la tablature côte à côte dans le même onglet. Si YouTube refuse le lecteur intégré, l’extension affiche la piste choisie directement sur YouTube. « Retour à RiffTake » retrouve le mixeur à la position de lecture.</p>
    <p>« Synchroniser YouTube » ouvre la vidéo avec la tablature en dessous. « Deux fenêtres » garde le mixeur dans une fenêtre séparée.</p>
    <p>Chaque chiffre indique la case à jouer, de la corde aiguë en haut à la plus grave en bas. Le 0 indique une corde à vide. Cliquez sur une note pour placer le lecteur à cet instant.</p>
    <p>Si la tablature est en retard, cliquez sur le signe − de « Décalage ». Si elle est en avance, cliquez sur +. La valeur centrale remet le décalage à zéro. Le réglage est mémorisé par vidéo YouTube dans ce navigateur.</p>
    <p>« Hauteur » suit le son dominant de la guitare ou de la basse. Le vert indique les bends détectés. Un blanc signale une hauteur incertaine ou un silence. Cliquez sur la courbe pour réécouter un détail. La piste « Guitare solo » permet de mieux distinguer les bends du reste du mix.</p>
    <p>« Paroles » transcrit la piste Voix sur le serveur RiffTake. Cliquez sur un mot pour le réécouter ou sur la prochaine ligne pour rejoindre la reprise du chant. Comme les cases, les paroles et leurs minutages sont estimés.</p>
    <p>« Cases vidéo » utilise la main visible ou les chiffres à l’écran pour choisir les cases de la piste actuelle. Cliquez à nouveau pour comparer avec le son seul. Survolez une case marquée d’un point ambré pour connaître sa source.</p>
    <p>« Affiner avec Astra » prépare une mesure de guitare pour ChatGPT. Écoutez l’extrait, vérifiez les images éventuelles, puis choisissez le ZIP ou l’envoi à l’API OpenAI depuis le poste hôte. Cet envoi est facturé séparément. Vous décidez des corrections à appliquer.</p>
    <p>« Tab de la vidéo » lit directement les six lignes en caractères blancs sur fond noir avec curseur rouge. En l’absence de grille, RiffTake cherche la main sur le manche.</p>
    <p>Choisissez les guitares isolées, un solo, la basse ou le piano. Le haut-parleur coupe une piste et le casque permet d’en écouter une ou plusieurs ensemble. « Guitare solo » propose des passages à ajuster.</p>
    <p>La basse utilise quatre cordes, Mi La Ré Sol. Au piano, les notes aiguës sont en haut. La longueur de chaque barre indique sa durée. Les touches jouées s’allument ensemble. Cliquez sur une note pour revenir à son début.</p>
    <p>Les accords estimés apparaissent au-dessus des notes. D désigne Ré majeur, Dm Ré mineur et D7 Ré septième. Le nom correspond au son entendu, même avec un capodastre. Pour le solo et la basse, les accords sont estimés à partir de l’accompagnement. Cliquez sur un accord pour y revenir.</p>
    <p>La flèche montante indique un bend, la flèche descendante son relâché. « ½ » vaut un demi-ton et « full » un ton. Les arcs H et P indiquent un hammer-on ou un pull-off. La diagonale indique un slide. Activez le crayon puis cliquez sur une note pour corriger l’estimation.</p>
    <p>Le bouton MP4 enregistre une copie avec le son. Réservez-le aux vidéos que vous êtes autorisé à télécharger.</p>
    <h3><Keyboard /> Raccourcis</h3>
    {shortcuts.map(([key, text]) => <div key={key} className="shortcut"><span>{text}</span><kbd>{key}</kbd></div>)}
    <p className="credits">Démo tirée de <a href="https://www.youtube.com/watch?v=MQPW9yAhIjc" target="_blank" rel="noreferrer">Valhalla Shimmer TEST</a> de Wubaii
      {' '}(<a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">CC BY 3.0</a>). Extrait recadré de 48 secondes, tablature relue. Analyse locale avec Basic Pitch de Spotify.</p>
  </Modal>
}

function Settings({ initial, value, close, apply, instrument }: {
  instrument: 'guitar' | 'piano' | 'bass'
  initial: Options; value: Options; close: () => void; apply: (opts: Options) => void
}) {
  const [form, set] = useState(value)
  const [offset, setOffset] = useState(String(value.offset))
  return <Modal heading="Réglages de la tablature" close={close}>
    <form className="settings" onSubmit={e => { e.preventDefault(); apply({ ...form, offset: Number(offset) }); close() }}>
      {instrument === 'guitar' ? <>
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
      </> : <p>{instrument === 'bass' ? 'Basse 4 cordes · Mi La Ré Sol' : 'Piano · 88 touches'}</p>}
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
        <button type="button" onClick={() => { set(instrument === 'guitar' ? initial : { ...initial, tuning: value.tuning, capo: value.capo }); setOffset(String(initial.offset)) }}>Réinitialiser</button>
        <button className="primary" type="submit">Appliquer</button>
      </div>
    </form>
  </Modal>
}

function ExtensionSetup({ version, close }: { version: string; close: () => void }) {
  const [firefox, setFirefox] = useState(() => /Firefox\//.test(navigator.userAgent))
  return <Modal heading="Synchroniser YouTube" close={close}>
    <div className="setup-sync">
      {version && !needsUpdate(version) ? <strong>Extension RiffTake détectée</strong> : <>
        <strong>{version ? 'Mise à jour de l’extension disponible' : 'Extension RiffTake non détectée'}</strong>
        <p>L’extension affiche la partition et les paroles activées à côté du lecteur dans le même onglet YouTube.</p>
        <div className="extension-files">
          {['Chrome', 'Firefox'].map(browser => <a key={browser} href={'/RiffTake-' + browser + '.zip'} download
            className={(browser === 'Firefox') === firefox ? 'preferred' : ''}
            aria-label={'Télécharger l’extension pour ' + browser + ' (ZIP)'} onClick={() => setFirefox(browser === 'Firefox')}>
            <Download /><span>Télécharger pour {browser}</span><small>ZIP</small>
          </a>)}
        </div>
        <details open={!firefox}>
          <summary>Installer dans Chrome</summary>
          <ol>
            <li>Décompressez le ZIP dans un dossier à conserver.</li>
            <li>Ouvrez <code>chrome://extensions</code> et activez le mode développeur.</li>
            <li>Choisissez « Charger l’extension non empaquetée » puis le dossier qui contient <code>manifest.json</code>.</li>
          </ol>
        </details>
        <details open={firefox}>
          <summary>Installer dans Firefox</summary>
          <ol>
            <li>Ouvrez <code>about:debugging</code> puis « Ce Firefox ».</li>
            <li>Cliquez sur « Charger un module complémentaire temporaire » et sélectionnez directement le ZIP.</li>
          </ol>
          <p>Ce module de test est à recharger après chaque redémarrage de Firefox.</p>
        </details>
        <p>Rechargez cette page après l’installation.</p>
      </>}
      <p>Collez un lien YouTube dans la barre en haut puis cliquez sur « Transcrire ». Choisissez la piste et ouvrez la vue fractionnée ou cliquez sur « Synchroniser YouTube ».</p>
    </div>
  </Modal>
}

function needsUpdate(version: string) {
  return version === 'legacy' || /^1\.[0-5]\./.test(version)
}

function Workspace({ track, busy, onHelp, onSyncHelp }: {
  track: Track; busy: boolean; onHelp: () => void; onSyncHelp: () => void
}) {
  const initial = { tuning: 0, beats: 4, capo: 0, bpm: track.bpm, offset: 0 }
  const [saved] = useState(() => {
    if (track.kind !== 'youtube') return
    try {
      const state = JSON.parse(sessionStorage.getItem('riffline.return') || 'null')
      sessionStorage.removeItem('riffline.return')
      if (state?.id === track.videoId) return state as { prefs: Options; edits: Record<string, TabNote> }
    } catch { /* Storage can be disabled. */ }
  })
  const offsetKey = track.kind === 'youtube' ? 'riffline.offset.' + track.videoId : undefined
  const [prefs, setPrefs] = useState(() => {
    const config = saved?.prefs ?? initial
    if (!offsetKey || track.kind !== 'youtube') return config
    const query = new URLSearchParams(location.search)
    let ms = query.get('v') === track.videoId ? query.get('decalage') : null
    try { ms ??= localStorage.getItem(offsetKey) } catch { /* private browsing */ }
    return ms && Number.isInteger(+ms) && Math.abs(+ms) <= 5000 ? { ...config, offset: +ms } : config
  })
  const [inTab, setInTab] = useState(false)
  const [settings, configure] = useState(false)
  const [passages, showPassages] = useState(false)
  const [editing, selectNote] = useState<TabNote>()
  const [measure, review] = useState<number>()
  const { tuning, capo, beats, bpm, offset } = prefs
  function setOffset(ms: number) {
    setPrefs(prev => prev.offset === ms ? prev : { ...prev, offset: ms })
  }
  useEffect(() => {
    if (!offsetKey) return
    try {
      localStorage.setItem(offsetKey, String(offset))
      // Consume a one-time return value from the docked YouTube view.
      const url = new URL(location.href)
      if (url.searchParams.has('decalage')) {
        url.searchParams.delete('decalage')
        history.replaceState(null, '', url.href)
      }
    } catch { /* The control also works without persistent storage. */ }
  }, [offsetKey, offset])
  const seconds = beats * 60 / bpm
  const selection = useParts(track, tuning, capo, saved?.edits)
  const lyrics = useLyrics(track, selection)
  const { notes, pitch, part, piano } = selection
  const canReview = selection.isolated && (part === 'lead' || part === 'guitar') && !selection.stage
  const instrument = part === 'bass' || part === 'piano' ? part : 'guitar'
  const tuningMidi = part === 'bass' ? bassTuning.midi : tunings[tuning].midi
  const activeCapo = instrument === 'guitar' ? capo : 0
  const hasScore = selection.ready && !selection.missingStem && (!selection.stage || part === selection.requested)
  const chords = useMemo(() => detectChords(selection.harmony, bpm), [selection.harmony, bpm])
  const player = usePlayer(track, track.kind === 'demo' ? 22.83 : track.start ?? 0, piano ?? notes,
    offset / 1000, setOffset, selection.ready && !selection.missingStem)
  const bars = useMemo(() => getBars(notes, track.duration, seconds), [notes, track, seconds])
  const { send, pending, linked, split } = player.tab
  const paired = pending || linked
  const score = useMemo(() => ({
    part: parts[selection.part], partId: selection.part, title: track.title, bpm,
    duration: track.duration, seconds, beats, guided: selection.guided,
    strings: part === 'piano' ? [] : tuningMidi.map(label), notes: part === 'piano' ? piano ?? [] : undefined, chords, pitch, lyrics: lyrics.lines,
    bars: bars.map(bar => bar.map(n => ({
      time: n.time, duration: n.duration, string: n.string, fret: n.fret, muted: n.muted,
      midi: n.midi, technique: n.technique, review: n.review, down: n.technique === 'slide' ? slideDown(n) : undefined,
      targetMidi: n.targetMidi, bendStartTime: n.bendStartTime, bendEndTime: n.bendEndTime,
      releaseStartTime: n.releaseStartTime, releaseEndTime: n.releaseEndTime,
      amount: bendAmount(n), release: n.releaseEndTime !== undefined || undefined,
    }))),
  }), [selection.part, selection.guided, track, bpm, seconds, beats, tuningMidi, chords, bars, pitch, piano, lyrics.lines])
  const sendScore = useEffectEvent(() => send('score', { ...score, offset: offset / 1000 }))
  useEffect(() => {
    if (paired && hasScore) sendScore()
  }, [paired, hasScore, send, score])
  // Keep the large pitch array in the other tab between timing nudges.
  useEffect(() => {
    if (!paired || !hasScore) return
    if (player.tab.liveOffset) send('offset', offset)
    else sendScore()
  }, [paired, hasScore, player.tab.liveOffset, send, offset])
  useEffect(() => { if (paired) setInTab(false) }, [paired])

  function changeView() {
    if (inTab || track.kind !== 'youtube' || !player.error) return setInTab(!inTab)
    if (!player.tab.canDock) return onSyncHelp()
    try {
      sessionStorage.setItem('riffline.return', JSON.stringify({ id: track.videoId, prefs, edits: selection.edits }))
    } catch { /* Navigation still works without local preferences. */ }
    player.tab.openHere({ ...score, offset: offset / 1000 })
  }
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
        case 'ArrowLeft': if (event.shiftKey) setOffset(Math.max(-5000, offset - 50)); else prev(); break
        case 'ArrowRight': if (event.shiftKey) setOffset(Math.min(5000, offset + 50)); else next(); break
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
    <section className={'workspace' + (split ? ' side-by-side' : inTab ? ' in-tab' : '')} aria-label="Lecteur synchronisé">
      <Video track={track} player={player} />
      <Transport track={track} player={player} bpm={bpm} beats={beats} settings={openSettings} prev={prev} next={next}
        instrument={instrument} dockPending={!hasScore || lyrics.loading || !!selection.stage}
        inTab={inTab} changeView={changeView} showSyncHelp={onSyncHelp}
        passages={selection.part === 'lead' ? selection.ranges : undefined} />
    </section>
    {track.kind !== 'demo' && <PartControls track={track} selection={selection} player={player} compact={inTab || split}
      editRanges={() => { player.pause(); showPassages(true) }} time={time} seek={seek} />}
    {hasScore && <Tablature key={selection.part} title={track.title} bars={bars} chords={chords} prefs={{ ...prefs, capo: activeCapo }} time={time}
      seek={seek} settings={openSettings} part={selection.part} ranges={selection.ranges} setOffset={setOffset}
      pitch={pitch} pitchSource={selection.pitchSource} piano={piano} lyrics={track.kind === 'demo' ? undefined : lyrics}
      review={canReview ? n => { player.pause(); review(n) } : undefined} undo={selection.undoReview}
      edit={note => { player.pause(); selectNote(note) }} />}
    {measure && selection.isolated && (part === 'guitar' || part === 'lead') &&
      <Modal heading="Affiner avec Astra" close={() => review(undefined)}>
        <GuitarReview track={track} job={selection.isolated.id} initial={measure} part={part}
          notes={notes} bars={bars} seconds={seconds} chords={chords} tuning={tuningMidi} capo={capo}
          apply={(n, changes) => {
            selection.applyReview(n, changes)
            review(undefined)
            seek((n - 1) * seconds)
          }} />
      </Modal>}
    {passages && <Modal heading="Passages de guitare solo" close={() => showPassages(false)}>
      <PassageEditor value={selection.ranges} defaults={selection.defaults} duration={track.duration}
        time={Math.min(track.duration, Math.max(0, time))}
        apply={ranges => { selection.setRanges(ranges); showPassages(false) }} />
    </Modal>}
    {editing && <Modal heading="Corriger la note" close={() => selectNote(undefined)}>
      <NoteEditor note={editing} tuning={tuningMidi} capo={activeCapo} previous={notes.slice(0, notes.indexOf(editing)).reverse()}
        occupied={notes.filter(n => n !== editing && n.time === editing.time).map(n => n.string)}
        apply={note => { selection.edit(editing, note); selectNote(undefined) }} />
    </Modal>}
    {settings && <Settings instrument={instrument} value={prefs} initial={initial} apply={setPrefs} close={() => configure(false)} />}
  </>
}

function App() {
  const [track, setTrack] = useState<Track>(demo)
  const [session, setSession] = useState(0)
  const [url, setUrl] = useState('')
  const [help, showHelp] = useState(false)
  const [syncHelp, showSyncHelp] = useState(false)
  const extension = useExtensionVersion()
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
    const shared = !file && !video ? riffTakeLink(url, location.origin, import.meta.env.RIFFTAKE_HOSTS) : undefined
    const source = file ?? shared?.id ?? youtubeId(video ?? url)
    if (!source) {
      setError('Collez un lien YouTube valide ou une adresse de partition RiffTake.')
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
      // Reloading after enabling the companion extension should return to
      // this same score. Never put a local file name in the URL.
      if (!video) {
        const query = shared ? '?' + shared.params : typeof source === 'string' ? '?v=' + source : ''
        history.replaceState(null, '', location.pathname + query)
      }
      if (typeof source === 'string') setTrack({ ...result, kind: 'youtube', videoId: source,
        start: Math.max(0, Math.min(shared?.start ?? start, result.duration)) })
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
        }}><img width={38} height={35} src="/riff.svg" alt="" />RiffTake</button>
        <form className="source" onSubmit={event => { event.preventDefault(); void load() }}>
          <div className="url">
            <svg className="yt" viewBox="0 0 28 20" fill="none" aria-hidden="true">
              <rect x="0" y="0" width="28" height="20" rx="5.6" fill="#ff343e" />
              <path d="M11.5 5.7v8.6l7.2-4.3z" fill="#fff" />
            </svg>
            <input ref={link} aria-label="Lien YouTube" placeholder="Lien YouTube ou RiffTake…" value={url}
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
          {(!extension || needsUpdate(extension)) && <button className="install-extension"
            title="Télécharger l’extension RiffTake" aria-label="Télécharger l’extension RiffTake" aria-haspopup="dialog"
            onClick={() => showSyncHelp(true)}><Puzzle /><span>{extension ? 'Mise à jour' : 'Extension'}</span></button>}
          <button className="import" title="Importer un fichier audio ou vidéo" disabled={!!stage} onClick={() => upload.current?.click()}><Upload />Importer</button>
          <button className="icon-btn" title="Aide et raccourcis" onClick={() => showHelp(true)}><CircleHelp /></button>
        </div>
      </div>
    </header>
    <main>
      {error && <div role="alert" className="notice error"><span>{error}</span><button className="icon-btn" title="Fermer" onClick={() => setError('')}><X /></button></div>}
      {stage && <div role="status" className="notice"><LoaderCircle className="spin" />{stages[stage]}<button onClick={cancel}>Annuler</button></div>}
      <Workspace key={track.kind === 'demo' ? 'demo' : session} track={track} busy={!!stage} onHelp={() => showHelp(true)} onSyncHelp={() => showSyncHelp(true)} />
    </main>
    {syncHelp && <ExtensionSetup version={extension} close={() => showSyncHelp(false)} />}
    {help && <Help close={() => showHelp(false)} />}
    {drag && <div className="drop"><Upload />Déposer l’audio ou la vidéo</div>}
  </div>
}

const root = import.meta.hot?.data.root ?? createRoot(document.getElementById('root')!)
import.meta.hot?.dispose(data => { data.root = root })
root.render(<App />)
