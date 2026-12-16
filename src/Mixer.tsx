import { useEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from 'react'
import { AudioLines, ChevronDown, Drum, Guitar, Headphones, Layers3, LoaderCircle, MicVocal, Piano,
  RotateCcw, SlidersVertical, Volume2, VolumeX } from 'lucide-react'
import { defaultMix, gain, modified, stems, updateMix, waveformPath, type Stem, type Waveforms } from './mix'
import { clock } from './music'
import type { Player } from './usePlayer'

const instruments = {
  guitar: { label: 'Guitare', suffix: 'les guitares', color: '#bfea71', Icon: Guitar },
  vocals: { label: 'Voix', suffix: 'la voix', color: '#bea0f5', Icon: MicVocal },
  bass: { label: 'Basse', suffix: 'la basse', color: '#84c5ff', Icon: AudioLines },
  drums: { label: 'Batterie', suffix: 'la batterie', color: '#ffac79', Icon: Drum },
  piano: { label: 'Piano', suffix: 'le piano', color: '#74d9c4', Icon: Piano },
  other: { label: 'Autres', suffix: 'les autres instruments', color: '#e992b3', Icon: Layers3 },
}

function StemWave({ peaks, name, player, duration }: {
  peaks: number[]; name: string; player: Player; duration: number
}) {
  const d = useMemo(() => waveformPath(peaks), [peaks])
  const position = 100 * player.time / duration
  return <div className="stem-wave">
    <svg viewBox="0 0 512 40" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} opacity={.48} />
      <path d={d} style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }} />
    </svg>
    <i style={{ left: position + '%' }} />
    <input type="range" min={0} step={.01} max={duration} value={player.time} disabled={!player.ready}
      aria-label={'Position sur la piste ' + name} aria-valuetext={clock(player.time)}
      onChange={event => player.seek(+event.target.value)} />
  </div>
}

type Props = { id: string; waveforms: Waveforms; player: Player; duration: number; expanded: boolean; focus: 'guitar' | 'bass' | 'piano' }

export function Mixer({ id, waveforms, player, duration, expanded, focus }: Props) {
  const audio = useRef<Partial<Record<Stem, HTMLAudioElement | null>>>({})
  const [mix, dispatch] = useReducer(updateMix, undefined, defaultMix)
  const [open, setOpen] = useState(expanded)
  const [error, setError] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const changed = modified(mix)
  const { local, youtube, speed, playing, time, volume, ready, practice, stemClock } = player
  const { linked, muted: remoteMuted, send } = player.tab
  const active = !error && loaded && !practice && (changed || !!stemClock)
  useEffect(() => setOpen(expanded), [expanded])

  function checkReady() {
    if (stems.every(key => audio.current[key]?.readyState)) setLoaded(true)
  }

  useEffect(() => {
    if (error && stemClock) player.listenToStems(null)
  }, [error, stemClock])

  // Leave the native soundtrack intact until the first adjustment.
  useEffect(() => {
    if (!active || !ready) return
    if (linked) {
      const restore = remoteMuted.current
      send('mute', true)
      return () => send('mute', restore)
    }
    const video = local.current
    const yt = youtube.current
    const wasMuted = video?.muted ?? yt?.isMuted()
    if (video) video.muted = true
    yt?.mute()
    return () => {
      if (video) video.muted = !!wasMuted
      if (!wasMuted && yt && youtube.current === yt) yt.unMute()
    }
  }, [active, ready, local, youtube, linked, remoteMuted, send])

  // Keep even silent channels running so solo/mute are immediate during playback.
  useEffect(() => {
    const master = (youtube.current?.getVolume() ?? volume * 100) / 100
    const reference = stemClock?.currentTime ?? local.current?.currentTime ?? time
    for (const key of stems) {
      const stem = audio.current[key]
      if (!stem) continue
      if (!active || !ready) {
        stem.pause()
        continue
      }
      stem.volume = master * gain(mix, key)
      if (stem.playbackRate !== speed) stem.playbackRate = speed
      const tolerance = stem.paused ? .01 : local.current || stemClock ? .04 : .1
      if (stem !== stemClock && (!playing || !stem.seeking) && Math.abs(stem.currentTime - reference) > tolerance) {
        stem.currentTime = reference
      }
      if (!playing) stem.pause()
      else if (stem.paused && !stem.ended) {
        void stem.play().catch(e => { if (e.name !== 'AbortError') setError(true) })
      }
    }
  }, [active, ready, playing, speed, time, volume, mix, youtube, stemClock, local])

  useEffect(() => {
    const tracks = Object.values(audio.current)
    return () => { for (const stem of tracks) stem?.pause() }
  }, [])

  function controls(key: Stem, compact = false) {
    const { level, muted, solo } = mix[key]
    const { suffix, label } = instruments[key]
    return <>
      <button className="icon-btn mute" disabled={!loaded} aria-pressed={muted}
        title={(muted ? 'Rétablir ' : 'Couper ') + suffix} onClick={() => dispatch({ action: 'mute', id: key })}>
        {muted ? <VolumeX /> : <Volume2 />}
      </button>
      <label className="guitar-gain">{compact && label}
        <input aria-label={key === 'guitar' ? 'Volume de la guitare' : 'Volume · ' + label}
          type="range" min="0" max="100" step="1" disabled={!loaded} value={level}
          onChange={event => dispatch({ action: 'level', id: key, level: +event.target.value })} />
        <output className="mono">{level}%</output>
      </label>
      <button className={(compact ? 'btn listen' : 'icon-btn solo') + (solo ? ' on' : '')}
        title={'Écouter uniquement ' + suffix} aria-pressed={solo} disabled={!loaded}
        onClick={() => dispatch({ action: 'solo', id: key })}><Headphones />{compact && 'Isoler'}</button>
    </>
  }

  return <>
    {stems.map(key => <audio key={key} ref={el => { audio.current[key] = el }} preload="metadata"
      src={`/api/jobs/${id}/${key}.mp3`} onLoadedMetadata={checkReady} onError={() => setError(true)} />)}
    <div className="mixer">
      {error ? <span role="alert">Son des pistes indisponible. Relancez l’analyse.</span> : <>
        {player.stalled && !player.fallback && loaded && <span className="wait-youtube" role="status">YouTube tarde à démarrer.</span>}
        {!linked && !player.tab.pending && (player.fallback || youtube.current) && <button className={'btn prepare' + (player.stalled && !player.fallback ? ' alternative' : '')} disabled={!loaded}
          onClick={() => player.listenToStems(stemClock ? null : audio.current.guitar!)}>
          <Headphones />{stemClock ? player.error ? 'Revenir à la tablature' : 'Revenir à la vidéo'
            : player.fallback ? 'Écouter les pistes' : 'Audio seul'}
        </button>}
        {!open && <div className="quick-mix">{controls(focus, true)}</div>}
        {changed && <button className="icon-btn" title="Réinitialiser le mix" onClick={() => dispatch({ action: 'reset' })}>
          <RotateCcw /></button>}
        <button className="btn prepare expand-mix" aria-expanded={open} aria-controls="channels"
          onClick={() => setOpen(!open)}>{loaded ? <SlidersVertical /> : <LoaderCircle className="spin" />}
          6 pistes<ChevronDown className="caret" /></button>
      </>}
    </div>
    {!error && open && <div id="channels" className="channels" role="group" aria-label="Mixeur six pistes">
      {stems.map(key => {
        const { Icon, label, color } = instruments[key]
        return <div className={'channel' + (gain(mix, key) === 0 ? ' silent' : '')} key={key}
          style={{ '--channel': color } as CSSProperties} role="group" aria-label={label}>
          <span className="instrument"><Icon />{label}</span>
          <StemWave peaks={waveforms[key]} name={label} player={player} duration={duration} />
          {controls(key)}
        </div>
      })}
    </div>}
  </>
}

export function Prepare({ onClick }: { onClick: () => void }) {
  return <button className="btn prepare" onClick={onClick}><SlidersVertical />Séparer les 6 pistes</button>
}
