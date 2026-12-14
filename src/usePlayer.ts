import { useEffect, useRef, useState } from 'react'
import type { Track } from './music'

let youtubeScript: Promise<void> | undefined
function loadYouTube() {
  if (typeof YT !== 'undefined' && YT.Player) return Promise.resolve()
  return youtubeScript ??= new Promise<void>((resolve, reject) => {
    const tag = document.createElement('script')
    const fail = () => {
      clearTimeout(timer)
      tag.remove()
      youtubeScript = undefined
      reject(new Error('Le lecteur YouTube est inaccessible. Vérifiez la connexion ou importez le fichier.'))
    }
    const timer = setTimeout(fail, 15000)
    Object.assign(window, { onYouTubeIframeAPIReady: () => { clearTimeout(timer); resolve() } })
    tag.addEventListener('error', fail)
    tag.src = 'https://www.youtube.com/iframe_api'
    document.head.appendChild(tag)
  })
}

type Loop = { from: number; to?: number }
const defaultRates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

export function usePlayer(track: Track, initial: number) {
  const local = useRef<HTMLVideoElement>(null)
  const embed = useRef<HTMLDivElement>(null)
  const youtube = useRef<YT.Player | null>(null)
  const [time, setTime] = useState(initial)
  const [playing, setPlaying] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [speed, setSpeed] = useState(1)
  const [rates, setRates] = useState(defaultRates)
  const [volume, setVolume] = useState(0.8)
  const [loop, setLoop] = useState<Loop | null>(null)
  const lastSeek = useRef({ target: initial, until: 0 })
  const { duration } = track

  useEffect(() => {
    if (track.kind !== 'youtube') {
      const video = local.current!
      const loaded = () => {
        video.volume = 0.8
        video.currentTime = initial
        setReady(true)
      }
      const failed = () => setError('Format illisible par ce navigateur. Essayez un fichier MP4, WebM ou MP3.')
      const play = () => setPlaying(true)
      const pause = () => setPlaying(false)
      video.addEventListener('loadedmetadata', loaded)
      video.addEventListener('play', play)
      video.addEventListener('pause', pause)
      video.addEventListener('error', failed)
      video.src = track.url
      return () => {
        video.removeEventListener('loadedmetadata', loaded)
        video.removeEventListener('play', play)
        video.removeEventListener('pause', pause)
        video.removeEventListener('error', failed)
        video.pause()
        video.removeAttribute('src')
        video.load()
      }
    }

    let disposed = false
    let player: YT.Player | undefined
    let timeout: number | undefined
    loadYouTube().then(() => {
      if (disposed || !embed.current) return
      const slot = document.createElement('div')
      embed.current.replaceChildren(slot)
      timeout = window.setTimeout(() => {
        if (!disposed) setError('Le lecteur YouTube ne répond pas. Réessayez ou importez le fichier.')
      }, 20000)
      player = new YT.Player(slot, {
        videoId: track.videoId, width: '100%', height: '100%',
        playerVars: { start: Math.floor(initial), playsinline: 1, rel: 0, origin: window.location.origin, hl: 'fr' },
        events: {
          onReady({ target }) {
            if (disposed) return
            clearTimeout(timeout)
            setError('')
            youtube.current = target
            target.setVolume(80)
            setRates(target.getAvailablePlaybackRates() || [1])
            setReady(true)
          },
          onStateChange({ data, target }) {
            if (disposed) return
            setPlaying(data === YT.PlayerState.PLAYING)
            const options = target.getAvailablePlaybackRates()
            if (options?.length) setRates(options)
          },
          onPlaybackRateChange({ data }) { setSpeed(data) },
          onError() {
            clearTimeout(timeout)
            setPlaying(false)
            setReady(false)
            setError('Lecture YouTube indisponible pour cette vidéo. Vous pouvez importer son fichier.')
          },
        },
      })
    }).catch(e => {
      clearTimeout(timeout)
      if (!disposed) setError(e.message)
    })
    return () => {
      disposed = true
      clearTimeout(timeout)
      youtube.current = null
      player?.destroy()
    }
  }, [track, initial])

  function seek(target: number) {
    const t = Math.min(duration, Math.max(0, target))
    // YouTube acknowledges a seek asynchronously. Ignore stale timestamps briefly.
    lastSeek.current = { target: t, until: performance.now() + 600 }
    if (local.current) local.current.currentTime = t
    youtube.current?.seekTo(t, true)
    setTime(t)
    if (loop && (t < loop.from || (loop.to !== undefined && t >= loop.to))) setLoop(null)
  }

  function play() {
    if (local.current) void local.current.play().catch(e => {
      if (e.name !== 'AbortError') setError('La lecture a échoué. Vérifiez le format du média.')
    })
    youtube.current?.playVideo()
  }

  function pause() {
    local.current?.pause()
    youtube.current?.pauseVideo()
  }

  function toggle() {
    if (!ready) return
    if (playing) return pause()
    if (time >= duration - 0.02) seek(loop?.from ?? 0)
    play()
  }

  function changeRate(value: number) {
    if (local.current) {
      local.current.playbackRate = value
      setSpeed(value)
    }
    youtube.current?.setPlaybackRate(value)
  }

  function changeVolume(value: number) {
    if (local.current) local.current.volume = value
    youtube.current?.unMute()
    youtube.current?.setVolume(value * 100)
    setVolume(value)
  }

  function markLoop() {
    if (loop?.to !== undefined) setLoop(null)
    else if (!loop) setLoop({ from: Math.min(time, Math.max(0, duration - 0.25)) })
    else {
      const to = Math.min(duration, Math.max(time, loop.from + 0.25))
      setLoop({ from: loop.from, to })
      seek(loop.from)
    }
  }

  useEffect(() => {
    if (!ready) return
    let timer: number
    function update() {
      const yt = youtube.current
      const cued = yt && [YT.PlayerState.UNSTARTED, YT.PlayerState.CUED].includes(yt.getPlayerState())
      const current = local.current?.currentTime ?? (cued ? undefined : yt?.getCurrentTime())
      const seekPending = current !== undefined && performance.now() < lastSeek.current.until &&
        Math.abs(current - lastSeek.current.target) > 0.35
      if (current !== undefined && Number.isFinite(current) && !seekPending) {
        lastSeek.current.until = 0
        if (loop?.to && current >= loop.to - 0.008 && (playing || local.current?.ended ||
          youtube.current?.getPlayerState() === YT.PlayerState.ENDED)) {
          seek(loop.from)
          play()
        } else {
          setTime(Math.min(current, duration))
        }
      }
      timer = window.setTimeout(update, playing ? 22 : 140)
    }
    update()
    return () => clearTimeout(timer)
  }, [duration, playing, ready, loop])

  return {
    local, embed, youtube, time, ready, error, playing, seek, toggle, pause,
    rates, speed, changeRate, volume, changeVolume, loop, markLoop,
  }
}

export type Player = ReturnType<typeof usePlayer>
