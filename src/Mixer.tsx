import { useEffect, useRef, useState } from 'react'
import { Guitar, Headphones, LoaderCircle, Volume2, VolumeX } from 'lucide-react'
import type { Player } from './usePlayer'

export function Mixer({ id, player }: { id: string; player: Player }) {
  const guitar = useRef<HTMLAudioElement>(null)
  const backing = useRef<HTMLAudioElement>(null)
  const [level, setLevel] = useState(100)
  const [alone, setAlone] = useState(false)
  const [error, setError] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const last = useRef(100)
  const active = !error && loaded && (alone || level < 100)
  const { local, youtube, speed, playing, time, volume, ready } = player

  function checkReady() {
    if (guitar.current?.readyState && backing.current?.readyState) setLoaded(true)
  }

  // At 100% use the original soundtrack. Never double the native audio.
  useEffect(() => {
    if (!active || !ready) return
    const video = local.current
    const yt = youtube.current
    const wasMuted = video?.muted ?? yt?.isMuted()
    if (video) video.muted = true
    yt?.mute()
    return () => {
      if (video) video.muted = !!wasMuted
      if (!wasMuted && yt && youtube.current === yt) yt.unMute()
    }
  }, [active, ready, local, youtube])

  // Video stays the master clock, including when seeking in the YouTube iframe.
  useEffect(() => {
    const strings = guitar.current!
    const band = backing.current!
    if (!active || !ready || !playing) {
      strings.pause()
      band.pause()
      return
    }
    const gain = (youtube.current?.getVolume() ?? volume * 100) / 100
    strings.volume = gain * (alone ? 1 : level / 100)
    band.volume = alone ? 0 : gain
    for (const stem of [strings, band]) {
      if (stem.playbackRate !== speed) stem.playbackRate = speed
      if (stem.paused || Math.abs(stem.currentTime - time) > .115) stem.currentTime = time
      if (stem.paused && !stem.ended) {
        void stem.play().catch(e => { if (e.name !== 'AbortError') setError(true) })
      }
    }
  }, [active, ready, playing, speed, time, level, volume, alone, youtube])

  useEffect(() => {
    const tracks = [guitar.current!, backing.current!]
    return () => { for (const stem of tracks) stem.pause() }
  }, [])

  const toggle = () => {
    if (level > 0) last.current = level
    setLevel(level ? 0 : last.current)
    setAlone(false)
  }
  return <div className="mixer">
    <audio ref={guitar} preload="auto" src={`/api/jobs/${id}/guitar.mp3`} onLoadedMetadata={checkReady} onError={() => setError(true)} />
    <audio ref={backing} preload="auto" src={`/api/jobs/${id}/backing.mp3`} onLoadedMetadata={checkReady} onError={() => setError(true)} />
    {error ? <span role="alert">Pistes indisponibles. Relancez l’analyse.</span> : <>
      <button className="icon-btn" disabled={!loaded} title={level ? 'Couper les guitares' : 'Rétablir les guitares'} onClick={toggle}>
        {!loaded ? <LoaderCircle className="spin" /> : level || alone ? <Volume2 /> : <VolumeX />}
      </button>
      <label className="guitar-gain">Guitare
        <input aria-label="Volume de la guitare" type="range" min="0" max="100" step="1"
          disabled={!loaded} value={alone ? 100 : level} onChange={event => {
            setAlone(false)
            setLevel(+event.target.value)
          }} />
        <output className="mono">{alone ? 100 : level}%</output>
      </label>
      <button className={'btn listen' + (alone ? ' on' : '')} title="Écouter uniquement les guitares"
        aria-pressed={alone} onClick={() => setAlone(!alone)} disabled={!loaded}><Headphones />Isoler</button>
    </>}
  </div>
}

export function Prepare({ onClick }: { onClick: () => void }) {
  return <button className="btn prepare" onClick={onClick}><Guitar />Séparer les guitares</button>
}
