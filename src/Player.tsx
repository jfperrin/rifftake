import { memo, useRef, useState } from 'react'
import { AudioLines, ChevronDown, Expand, Gauge, Guitar, LoaderCircle, Minimize,
  Pause, Play, Repeat2, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from 'lucide-react'
import type { Player } from './usePlayer'
import { clock, type Track } from './music'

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

function Waveform({ player, track }: { player: Player; track: Track }) {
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
  prev: () => void; next: () => void; settings: () => void
}

export function Transport({ player, track, bpm, beats, prev, next, settings }: Props) {
  const { loop, speed, playing, ready } = player
  return <div className="transport">
    <div className="info">
      {track.kind === 'demo' && <a className="artist" href="https://www.youtube.com/watch?v=MQPW9yAhIjc" target="_blank" rel="noreferrer">Wubaii</a>}
      {track.kind === 'youtube' && <a className="artist" target="_blank" rel="noreferrer" href={'https://youtu.be/' + track.videoId}>YouTube</a>}
      <h1 title={track.title}>{track.title}</h1>
      <div className="meta">
        <span><Guitar />{track.kind === 'demo' ? 'Guitare électrique' : 'Guitare'}</span>
        <i />
        <button onClick={settings} title="Modifier le tempo estimé"><Metronome />{bpm} BPM</button>
        <i />
        <button onClick={settings} title="Modifier la mesure">{beats}/4</button>
      </div>
    </div>
    <Waveform player={player} track={track} />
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
