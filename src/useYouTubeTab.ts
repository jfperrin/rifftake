import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'

type Command = 'play' | 'pause' | 'seek' | 'volume' | 'mute' | 'rate' | 'disconnect' | 'score' | 'offset' | 'focus' | 'retry'
type Snapshot = { time: number; playing: boolean; speed: number; volume: number; muted: boolean }
type Phase = 'off' | 'opening' | 'linked'
const hints = {
  opening: 'Connexion à l’onglet YouTube…',
  loading: 'Onglet ouvert. En attente du lecteur vidéo…',
  player: 'Le lecteur attend le démarrage de la vidéo.',
  ad: 'La tablature reprendra après la publicité.',
  access: 'L’extension ne répond pas sur YouTube. Dans ' + (/Firefox\//.test(navigator.userAgent) ? 'about:addons' : 'chrome://extensions') + ', vérifiez que Riffline est autorisé sur www.youtube.com, puis rechargez l’onglet YouTube.',
  error: 'Le lecteur ne répond pas. Vérifiez la vidéo ou le message affiché dans l’onglet YouTube.',
}
type Stage = keyof typeof hints

function listenForExtension(check: () => void) {
  window.addEventListener('riffline-ready', check)
  return () => window.removeEventListener('riffline-ready', check)
}

export function useExtensionVersion() {
  return useSyncExternalStore(listenForExtension, () => {
    const data = document.documentElement.dataset
    return data.rifflineSync === '1' ? data.rifflineVersion || 'legacy' : ''
  })
}

// Only the score and transport events for this pair of tabs cross the bridge.
export function useYouTubeTab(videoId: string | undefined, update: (data: Snapshot) => void, stop: () => void,
  setOffset: (ms: number) => void) {
  const version = useExtensionVersion()
  const [phase, setPhase] = useState<Phase>('off')
  const [stage, setStage] = useState<Stage>('opening')
  const [message, setMessage] = useState('')
  const [split, setSplit] = useState(false)
  const [layoutError, setLayoutError] = useState('')
  const muted = useRef(false)
  const session = useRef(false)
  const send = useCallback((type: Command, value?: number | boolean | object) => {
    if (videoId && session.current) {
      window.postMessage({ source: 'riffline', videoId, type, value }, location.origin)
    }
  }, [videoId])
  const onState = useEffectEvent(update)
  const onStop = useEffectEvent(stop)
  const onOffset = useEffectEvent(setOffset)

  function reset() {
    session.current = false
    setPhase('off')
    setSplit(false)
    setLayoutError('')
    setMessage('')
    stop()
  }

  function open() {
    stop()
    setMessage('')
    session.current = true
    setStage('opening')
    setPhase('opening')
  }

  function openHere(score: object) {
    setLayoutError('')
    window.postMessage({ source: 'riffline', videoId, type: 'open-here', value: score }, location.origin)
  }

  function disconnect() {
    send('pause')
    send('disconnect')
    reset()
  }

  function retry() {
    setStage('opening')
    setMessage('')
    send('retry')
  }

  // Also cover an invalidated extension context that cannot report failure.
  useEffect(() => {
    if (phase !== 'opening' || (stage !== 'opening' && stage !== 'loading')) return
    const id = setTimeout(() => setStage(stage === 'opening' ? 'access' : 'error'), 12000)
    return () => clearTimeout(id)
  }, [phase, stage])

  const onClosed = useEffectEvent(reset)
  useEffect(() => {
    if (!videoId) return
    function receive(event: MessageEvent) {
      const d = event.data
      if (event.source !== window || event.origin !== location.origin ||
          d?.source !== 'riffline-extension' || d.videoId !== videoId) return
      if (d.type === 'here-error') {
        setLayoutError('Impossible d’ouvrir cette vue. Rechargez l’extension Riffline, puis cette page.')
        return
      }
      if (!session.current) return
      if (d.type === 'closed') {
        onClosed()
      } else if (d.type === 'offset' && Number.isInteger(d.value) && Math.abs(d.value) <= 5000) {
        onOffset(d.value)
      } else if (d.type === 'layout') {
        setSplit(d.split === true)
        setLayoutError(typeof d.error === 'string' ? d.error : '')
      } else if (d.type === 'progress' && Object.hasOwn(hints, d.stage)) {
        onStop()
        setPhase('opening')
        setStage(d.stage)
        setMessage('')
      } else if (d.type === 'blocked') {
        setMessage('Lancez la lecture dans l’onglet YouTube.')
      } else if (d.type === 'state' && Number.isFinite(d.time) && d.time >= 0 &&
          Number.isFinite(d.speed) && d.speed > 0 && d.speed <= 4 && Number.isFinite(d.volume) &&
          d.volume >= 0 && d.volume <= 1 && typeof d.muted === 'boolean' && typeof d.playing === 'boolean') {
        if (d.playing) setMessage('')
        muted.current = d.muted
        setPhase('linked')
        onState(d)
      }
    }
    window.addEventListener('message', receive)
    return () => {
      send('disconnect')
      session.current = false
      window.removeEventListener('message', receive)
    }
  }, [videoId, send])

  return {
    available: !!version && version !== 'legacy', legacy: version === 'legacy',
    liveOffset: !!version && version !== 'legacy' && !/^1\.[0-3]\./.test(version),
    canDock: !!version && version !== 'legacy' && !version.startsWith('1.1.'), openHere,
    linked: phase === 'linked', pending: phase === 'opening', split, layoutError, stage,
    message: message || (phase === 'opening' ? hints[stage] : ''),
    muted, send, open, disconnect, retry,
  }
}
