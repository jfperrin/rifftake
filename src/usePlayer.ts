import { useEffect, useRef, useState } from 'react'
import type { Track } from './music'
import { TabSound, type PlayableNote } from './tabSound'
import { useYouTubeTab } from './useYouTubeTab'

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

function youtubeError(code: number) {
  switch (code) {
    case 101: case 150: return 'Cette vidéo ne peut être lue que sur YouTube.'
    case 100: return 'Cette vidéo est privée ou a été retirée.'
    case 153: return 'YouTube n’a pas pu identifier ce lecteur.'
    case 5: return 'YouTube n’a pas pu lire ce passage.'
    default: return 'Le lecteur YouTube est indisponible.'
  }
}

export function usePlayer(track: Track, initial: number, notes: PlayableNote[], offset: number, setOffset: (ms: number) => void, scoreReady: boolean) {
  const local = useRef<HTMLVideoElement>(null)
  const embed = useRef<HTMLDivElement>(null)
  const youtube = useRef<YT.Player | null>(null)
  const [stemClock, setStemClock] = useState<HTMLAudioElement | null>(null)
  const [time, setTime] = useState(initial)
  const [playing, setPlaying] = useState(false)
  const [buffering, setBuffering] = useState(false)
  const [stalled, setStalled] = useState(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const [sound] = useState(() => new TabSound())
  const [soundError, setSoundError] = useState(false)
  const [relocation, relocated] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [rates, setRates] = useState(defaultRates)
  const [volume, setVolume] = useState(0.8)
  const volumeRef = useRef(volume)
  const [loop, setLoop] = useState<Loop | null>(null)
  const lastSeek = useRef({ target: initial, until: 0 })
  const { duration } = track
  const tab = useYouTubeTab(track.kind === 'youtube' ? track.videoId : undefined, state => {
    if (performance.now() < lastSeek.current.until && Math.abs(state.time - lastSeek.current.target) > .35) return
    lastSeek.current.until = 0
    setSpeed(state.speed)
    setPlaying(state.playing)
    setVolume(state.volume)
    volumeRef.current = state.volume
    if (state.playing && loop?.to && state.time >= loop.to) seek(loop.from)
    else setTime(Math.min(duration, state.time))
  }, () => {
    lastSeek.current.until = 0
    setReady(false)
    setRates(defaultRates)
    setPlaying(false)
    setStemClock(null)
  }, setOffset)
  // Only one playback clock may run. Detach a working iframe as well when
  // switching to the official tab, and rebuild it at the last known time.
  const fallback = track.kind === 'youtube' && (!!error || !!stemClock || tab.linked || tab.pending)
  const practice = fallback && !stemClock && !tab.linked && !tab.pending

  // The iframe can signal ready and then buffer indefinitely on a deep
  // seek. Keep the requested position and offer the synchronised stems.
  useEffect(() => {
    if (!buffering || fallback) {
      setStalled(false)
      return
    }
    const timer = window.setTimeout(() => setStalled(true), 7000)
    return () => clearTimeout(timer)
  }, [buffering, fallback])

  useEffect(() => () => sound.dispose(), [sound])

  // Use the actual tablature (including corrections) as a playable score when
  // YouTube declines the embed. A monotonic clock keeps long passages in time.
  useEffect(() => {
    if (!practice || !playing) return
    let start = performance.now()
    let at = time
    let disposed = false
    function pluck() {
      void sound.start(notes, at - offset, speed, volumeRef.current).catch(() => {
        if (!disposed) setSoundError(true)
      })
    }
    pluck()
    const timer = window.setInterval(() => {
      let next = at + (performance.now() - start) / 1000 * speed
      if (loop?.to !== undefined && next >= loop.to) {
        at = next = loop.from
        start = performance.now()
        pluck()
      } else if (next >= duration) {
        setPlaying(false)
        next = duration
      }
      sound.tick(next - offset)
      setTime(next)
    }, 22)
    return () => { disposed = true; clearInterval(timer); sound.stop() }
  }, [practice, playing, speed, loop, relocation, notes, offset, sound, duration])

  useEffect(() => { sound.volume(volume) }, [sound, volume])

  useEffect(() => {
    if (fallback) return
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
    const fail = (message: string) => {
      if (disposed) return
      clearTimeout(timeout)
      setPlaying(false)
      setReady(false)
      setError(message)
      setRates(defaultRates)
    }
    loadYouTube().then(() => {
      if (disposed || !embed.current) return
      const slot = document.createElement('div')
      embed.current.replaceChildren(slot)
      timeout = window.setTimeout(() => fail('Le lecteur YouTube ne répond pas.'), 20000)
      player = new YT.Player(slot, {
        videoId: track.videoId, width: '100%', height: '100%',
        playerVars: { start: Math.floor(time), playsinline: 1, rel: 0, origin: window.location.origin, hl: 'fr' },
        events: {
          onReady({ target }) {
            if (disposed) return
            clearTimeout(timeout)
            setError('')
            youtube.current = target
            target.setVolume(volume * 100)
            target.setPlaybackRate(speed)
            setRates(target.getAvailablePlaybackRates() || [1])
            setReady(true)
          },
          onStateChange({ data, target }) {
            if (disposed) return
            if (data === YT.PlayerState.BUFFERING) setBuffering(true)
            else if (data !== YT.PlayerState.UNSTARTED) setBuffering(false)
            setPlaying(data === YT.PlayerState.PLAYING)
            const options = target.getAvailablePlaybackRates()
            if (options?.length) setRates(options)
          },
          onPlaybackRateChange({ data }) { if (!disposed) setSpeed(data) },
          onError({ data }) { fail(youtubeError(data)) },
        },
      })
    }).catch(e => {
      fail(e.message)
    })
    return () => {
      disposed = true
      clearTimeout(timeout)
      setBuffering(false)
      youtube.current = null
      player?.destroy()
    }
  }, [track, initial, fallback, attempt])

  // Only after an explicit choice, use one of the local tracks as the clock.
  // Mixer starts, pauses and synchronizes all tracks from the same state.
  function listenToStems(clock: HTMLAudioElement | null) {
    if (!clock && !error) return retryYouTube()
    if (clock) clock.currentTime = time
    setReady(false)
    setStemClock(clock)
    setRates(defaultRates)
    setPlaying(!!clock)
  }

  function retryYouTube() {
    setPlaying(false)
    setReady(false)
    setStemClock(null)
    setError('')
    retry(n => n + 1)
  }

  function seek(target: number) {
    const t = Math.min(duration, Math.max(0, target))
    // YouTube acknowledges a seek asynchronously. Ignore stale timestamps briefly.
    lastSeek.current = { target: t, until: performance.now() + 600 }
    if (tab.linked) tab.send('seek', t)
    const media = stemClock ?? local.current
    if (media) media.currentTime = t
    youtube.current?.seekTo(t, true)
    setTime(t)
    if (practice) relocated(n => n + 1)
    if (loop && (t < loop.from || (loop.to !== undefined && t >= loop.to))) setLoop(null)
  }

  function play() {
    if (tab.linked) return tab.send('play')
    if (tab.pending) return
    if (fallback) return setPlaying(true)
    if (local.current) void local.current.play().catch(e => {
      if (e.name !== 'AbortError') setError('La lecture a échoué. Vérifiez le format du média.')
    })
    if (youtube.current) {
      setBuffering(true)
      youtube.current.playVideo()
    }
  }

  function pause() {
    if (tab.linked) return tab.send('pause')
    if (fallback) return setPlaying(false)
    local.current?.pause()
    youtube.current?.pauseVideo()
  }

  function toggle() {
    if ((!ready && !fallback) || (practice && !scoreReady)) return
    if (playing) return pause()
    if (time >= duration - 0.02) seek(loop?.from ?? 0)
    play()
  }

  function changeRate(value: number) {
    if (tab.linked) return tab.send('rate', value)
    if (fallback) return setSpeed(value)
    if (local.current) {
      local.current.playbackRate = value
      setSpeed(value)
    }
    youtube.current?.setPlaybackRate(value)
  }

  function changeVolume(value: number) {
    if (tab.linked) tab.send('volume', value)
    volumeRef.current = value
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
    if (!ready && !stemClock) return
    let timer: number
    function update() {
      const yt = youtube.current
      // While buffering YouTube can report 0 for many seconds on a deep link.
      // Preserve the requested position until the iframe has a usable clock.
      const usable = yt && [YT.PlayerState.PLAYING, YT.PlayerState.PAUSED, YT.PlayerState.ENDED].includes(yt.getPlayerState())
      const media = stemClock ?? local.current
      const current = media?.currentTime ?? (usable ? yt.getCurrentTime() : undefined)
      const seekPending = current !== undefined && performance.now() < lastSeek.current.until &&
        Math.abs(current - lastSeek.current.target) > 0.35
      if (current !== undefined && Number.isFinite(current) && !seekPending) {
        lastSeek.current.until = 0
        if (loop?.to && current >= loop.to - 0.008 && (playing || media?.ended ||
          youtube.current?.getPlayerState() === YT.PlayerState.ENDED)) {
          seek(loop.from)
          play()
        } else {
          if (stemClock?.ended) setPlaying(false)
          setTime(Math.min(current, duration))
        }
      }
      timer = window.setTimeout(update, playing ? 22 : 140)
    }
    update()
    return () => clearTimeout(timer)
  }, [duration, playing, ready, loop, stemClock])

  return {
    local, embed, youtube, tab, time, ready: (ready || fallback) && !tab.pending && (!practice || scoreReady), error, playing, stalled, seek, toggle, pause, stemClock, listenToStems,
    fallback, practice, soundError, retryYouTube,
    rates, speed, changeRate, volume, changeVolume, loop, markLoop,
  }
}

export type Player = ReturnType<typeof usePlayer>
