import { memo, useRef, useState } from 'react'
import { AppWindow, AudioLines, ChevronDown, Columns2, Expand, ExternalLink, Gauge, Guitar, Link2, LoaderCircle, Minimize, PanelsTopLeft, RotateCw,
  Pause, Piano, Play, Repeat2, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from 'lucide-react'
import type { Player } from './usePlayer'
import { clock, type Track } from './music'
import type { Passage } from './passages'
import { VideoDownload } from './VideoDownload'

export function Video({ track, player }: { track: Track; player: Player }) {
  const panel = useRef<HTMLDivElement>(null)
  const [big, setBig] = useState(false)
  const [first, setFirst] = useState(true)
  const lastVolume = useRef(0.8)
  const { playing, ready, error, local, embed, volume, changeVolume } = player

  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen()
    else if (document.fullscreenEnabled) void panel.current?.requestFullscreen()
    else setBig(!big)
  }

  if (track.kind === 'youtube' && player.fallback) {
    const url = 'https://youtu.be/' + track.videoId + '?t=' + Math.floor(player.time)
    const { tab } = player
    const stalled = tab.pending && (tab.stage === 'access' || tab.stage === 'error')
    if (tab.pending || tab.linked) return <div className={'screen practice tab-player' + (tab.linked ? ' linked' : '')}>
      <div className="practice-mode">{tab.linked || stalled ? <Link2 /> : <LoaderCircle className="spin" />}
        {tab.linked ? 'Onglet YouTube synchronisé' : stalled ? 'Connexion interrompue' : 'Connexion à YouTube…'}</div>
      {(!tab.split || tab.message) && <p role="status">{tab.message || 'La tablature apparaît sous la vidéo sur YouTube.'}</p>}
      <div className="practice-actions">
        {stalled ? <button className="primary" onClick={tab.retry}><RotateCw />Reconnecter</button> :
          (tab.linked || tab.stage === 'player') && <button className="primary"
          onClick={tab.linked ? player.toggle : () => tab.send('play')}>{playing ? <Pause /> : <Play />}
          {playing ? 'Pause' : 'Lire sur YouTube'}</button>}
        {!tab.split && <button onClick={() => tab.send('focus')}>Voir l’onglet</button>}
        <button onClick={tab.disconnect}>{tab.linked ? 'Dissocier' : 'Annuler'}</button>
      </div>
      {tab.linked && <div className="practice-options"><Volume1 />
        <input type="range" min="0" max="1" step=".01" aria-label="Volume général" value={volume}
          onChange={event => changeVolume(+event.target.value)} />
      </div>}
    </div>
    return <div className="screen practice">
      <div className="practice-mode"><AudioLines />{player.stemClock ? 'Pistes séparées' :
        !ready ? 'En attente de la partition' : player.soundError ? 'Défilement sans son' : 'Tablature synthétisée'}</div>
      {error && <p role="status">{error}</p>}
      <div className="practice-actions">
        <button className="primary" disabled={!ready} onClick={player.toggle}>{playing ? <Pause /> : <Play />}
          {playing ? 'Pause' : player.stemClock ? 'Lire les pistes' : 'Lire la tablature'}</button>
        <a href={url} target="_blank" rel="noreferrer">Ouvrir YouTube <ExternalLink /></a>
      </div>
      <div className="practice-options">
        <Volume1 /><input type="range" min="0" max="1" step=".01" aria-label="Volume général" value={volume}
          onChange={event => changeVolume(+event.target.value)} />
        {error && <button onClick={player.retryYouTube} title="Réessayer la lecture YouTube"><RotateCw />Réessayer</button>}
      </div>
    </div>
  }

  return <div ref={panel} className={'screen' + (big ? ' wide' : '')}>
    {track.kind === 'youtube' ? <div className="embed" ref={embed} /> : <>
      <video playsInline preload="auto" ref={local} aria-label={track.title}
        onPlay={() => setFirst(false)}
        className={first && track.kind === 'demo' && Math.abs(player.time - 22.83) < 0.1 ? 'cover' : ''} />
      {track.kind === 'audio' && <div className="audio-cover"><AudioLines size={85} strokeWidth={1} /></div>}
      <button className="video-hit" title={playing ? 'Pause' : 'Lecture'} aria-label={playing ? 'Mettre en pause' : 'Lire la vidéo'}
        onClick={player.toggle} disabled={!ready} />
      {track.kind === 'demo' && <span className={'demo-tag' + (playing ? ' fade' : '')}><i />Démo</span>}
      <div className={'video-controls' + (playing ? ' fade' : '')}>
        <button className="icon-btn" title={volume ? 'Couper le son' : 'Rétablir le son'}
          onClick={() => {
            if (volume) lastVolume.current = volume
            changeVolume(volume ? 0 : lastVolume.current)
          }}>
          {volume ? volume < 0.5 ? <Volume1 /> : <Volume2 /> : <VolumeX />}
        </button>
        <input aria-label="Volume" type="range" min="0" max="1" step="0.01" value={volume}
          onChange={event => changeVolume(+event.target.value)}
          style={{ backgroundSize: (volume * 100) + '% 100%' }} />
        <button className="icon-btn full" onClick={fullscreen} title="Plein écran">
          {big ? <Minimize /> : <Expand />}
        </button>
      </div>
    </>}
    {error ? <div className="media-error" role="alert">{error}</div> :
      !ready && <div className="media-error"><LoaderCircle className="spin" size={30} /></div>}
  </div>
}

const WaveBars = memo(function WaveBars({ waveform }: { waveform: number[] }) {
  const count = 114
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor(i * waveform.length / count)
    const end = Math.floor((i + 1) * waveform.length / count)
    const chunk = waveform.slice(start, end)
    const peak = Math.max(0, ...chunk)
    const average = chunk.reduce((a, b) => a + b, 0) / (chunk.length || 1)
    return <i key={i} style={{ height: Math.max(4, (peak * .5 + average * .5) ** 0.7 * 100) + '%' }} />
  })
})

function Waveform({ player, track, passages }: { player: Player; track: Track; passages?: Passage[] }) {
  const [hover, setHover] = useState<number>()
  const { duration, waveform } = track
  const { time, loop } = player
  const position = (seconds: number) => (100 * seconds / duration) + '%'
  const head = position(time)
  return <div className="timeline">
    <div className="waveform" onPointerMove={event => {
      const b = event.currentTarget.getBoundingClientRect()
      setHover(Math.min(1, Math.max(0, (event.clientX - b.left) / b.width)) * duration)
    }} onPointerLeave={() => setHover(undefined)}>
      {passages?.map(({ start, end }, i) => <i className="solo-zone" key={i} style={{ left: position(start), width: position(end - start) }} />)}
      <div className="peaks"><WaveBars waveform={waveform} /></div>
      <div className="peaks played" style={{ clipPath: `inset(0 calc(100% - ${head}) 0 0)` }}>
        <WaveBars waveform={waveform} />
      </div>
      {loop && <span className="selection" style={{ left: position(loop.from), right: loop.to ? position(duration - loop.to) : 'auto' }}>
        <b>A</b>{loop.to && <b>B</b>}
      </span>}
      <span className="playhead" style={{ left: head }} />
      {hover !== undefined && <span className="seek-tip" style={{ left: position(hover) }}>{clock(hover)}</span>}
      <input type="range" min={0} step={0.01} max={duration} value={time} aria-label="Position de lecture"
        aria-valuetext={clock(time)} disabled={!player.ready} onChange={e => player.seek(Number(e.target.value))} />
    </div>
    <div className="times mono"><span>{clock(time)}</span><span>{clock(duration)}</span></div>
  </div>
}

function Metronome() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M17.5 12.5 20 21H3L8.7 3h5.6l1.2 4M5 16h13M12 16l8-12M16.5 6l3 2" />
  </svg>
}

type Props = {
  player: Player; track: Track; bpm: number; beats: number
  passages?: Passage[]
  instrument: 'guitar' | 'bass' | 'piano'; dockPending: boolean
  showSyncHelp: () => void
  inTab: boolean; changeView: () => void
  prev: () => void; next: () => void; settings: () => void
}

export function Transport({ player, track, bpm, beats, prev, next, settings, passages, showSyncHelp, inTab, changeView, instrument, dockPending }: Props) {
  const { loop, speed, playing, ready, tab } = player
  const waitForScore = dockPending && !inTab && !!player.error && tab.canDock && track.kind === 'youtube'
  const syncId = track.kind === 'youtube' && tab.available ? track.videoId : undefined
  const paired = tab.linked || tab.pending
  return <div className="transport">
    <div className="info">
      <div className={'track-source' + (track.kind === 'youtube' ? ' source-details' : '')}>
        {track.kind === 'youtube' ? <>
          <a className="artist" target="_blank" rel="noreferrer" href={'https://youtu.be/' + track.videoId}>YouTube</a>
          {!player.fallback && <VideoDownload id={track.id} title={track.title} />}
        </> : track.kind === 'demo' ?
          <a className="artist" href="https://www.youtube.com/watch?v=MQPW9yAhIjc" target="_blank" rel="noreferrer">Wubaii</a> :
          <span className="artist">Fichier local</span>}
        {paired ? <span className="sync-status"><Link2 />
          {tab.linked ? 'YouTube synchronisé' : 'Liaison YouTube'}</span> :
          <button type="button" className="btn sync-tab" data-riffline-open={syncId}
            data-start={player.time} onClick={syncId ? tab.open : showSyncHelp}
            aria-haspopup={syncId ? undefined : 'dialog'}>
            <Link2 />Synchroniser YouTube
          </button>}
        {!paired && track.kind !== 'audio' && <button type="button" className="btn split-toggle"
          data-riffline-here={!waitForScore && player.error && tab.canDock && track.kind === 'youtube' ? track.videoId : undefined}
          data-start={player.time} disabled={waitForScore || !ready && !player.error && !inTab}
          aria-pressed={inTab} onClick={changeView}
          title={waitForScore ? 'Attendez la fin de la transcription' : inTab ? 'Replacer la tablature sous la vidéo' : 'Vidéo et tablature dans le même onglet'}>
          {inTab ? <AppWindow /> : <Columns2 />}{inTab ? 'Vue classique' : 'Vue fractionnée'}
        </button>}
        {track.kind === 'youtube' && <button type="button" className="btn window-toggle"
          data-riffline-split={paired ? '' : syncId} data-start={player.time}
          aria-pressed={tab.split} onClick={paired ? undefined : syncId ? tab.open : showSyncHelp}
          title={tab.split ? 'Réunir les onglets' : 'Deux fenêtres'}>
          <PanelsTopLeft />{tab.split ? 'Réunir les onglets' : paired ? 'Deux fenêtres' : null}
        </button>}
      </div>
      {tab.layoutError && <p className="download-error" role="alert">{tab.layoutError}</p>}
      <h1 title={track.title}>{track.title}</h1>
      <div className="meta">
        <span>{instrument === 'piano' ? <><Piano />Piano</> : <><Guitar />
          {instrument === 'bass' ? 'Basse' : track.kind === 'demo' ? 'Guitare électrique' : 'Guitare'}</>}</span>
        <i />
        <button onClick={settings} title="Modifier le tempo estimé"><Metronome />{bpm} BPM</button>
        <i />
        <button onClick={settings} title="Modifier la mesure">{beats}/4</button>
      </div>
    </div>
    <Waveform player={player} track={track} passages={passages} />
    <div className="controls">
      <div className="main-controls">
        <button className="icon-btn skip" title="Mesure précédente (←)" onClick={prev} disabled={!ready}><SkipBack /></button>
        <button className="play" aria-label={playing ? 'Pause' : 'Lecture'} title="Lecture / pause (Espace)"
          onClick={player.toggle} disabled={!ready}>
          {playing ? <Pause /> : <Play style={{ transform: 'translateX(1.5px)' }} />}
        </button>
        <button className="icon-btn skip" title="Mesure suivante (→)" onClick={next} disabled={!ready}><SkipForward /></button>
      </div>
      <div className="extras">
        <label className="btn speed">
          <Gauge />{speed.toString().replace('.', ',')}×<ChevronDown className="caret" />
          <select aria-label="Vitesse de lecture" value={speed} onChange={event => player.changeRate(+event.target.value)}>
            {player.rates.map(n => <option value={n} key={n}>{n.toString().replace('.', ',')}×</option>)}
          </select>
        </label>
        <button className={'btn loop' + (loop ? ' on' : '')} onClick={player.markLoop}
          disabled={!ready} aria-pressed={!!loop}
          title={!loop ? 'Définir le début de la boucle (L)' : loop.to ? 'Désactiver la boucle (L)' : 'Définir la fin de la boucle (L)'}>
          <Repeat2 />{!loop ? 'Boucle' : loop.to ? 'A – B' : 'Fin B'}
        </button>
      </div>
    </div>
  </div>
}
