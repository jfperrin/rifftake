const rifflineAd = () => !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting')
const rifflineVideo = () => document.querySelector('#movie_player video.html5-main-video') ||
    document.querySelector('#movie_player video') ||
    (document.querySelectorAll('video').length === 1 ? document.querySelector('video') : null)

// Do nothing in ordinary YouTube tabs. Only the worker can initiate a pair.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'riffline-video' || port.sender?.id !== chrome.runtime.id) return
  let videoId, target, video, originalMute, last, timer, blocked, sheet, stage
  let closed = false
  let split = false
  let waiting = true
  const sameVideo = () => location.pathname === '/watch' &&
    new URLSearchParams(location.search).get('v') === videoId

  function stop(pause = false) {
    if (closed) return
    closed = true
    clearInterval(timer)
    clearTimeout(blocked)
    sheet?.destroy()
    window.removeEventListener('pagehide', leave)
    if (video && sameVideo() && !rifflineAd() && rifflineVideo() === video) {
      if (pause) video.pause()
      if (originalMute !== undefined) video.muted = originalMute
    }
    port.disconnect()
  }
  // A page reload drops this port. The worker reconnects to the same tab.
  const leave = () => stop()
  function detach() {
    if (closed) return
    port.postMessage({ type: 'closed' })
    stop()
  }
  function progress(next) {
    if (stage === next) return
    stage = next
    last = undefined
    port.postMessage({ type: 'progress', stage })
  }

  function manualPlay() {
    if (!closed && sameVideo() && !rifflineAd() && video?.paused && !video.ended) {
      port.postMessage({ type: 'blocked' })
    }
  }

  function seek(t) {
    if (!video || !sameVideo() || rifflineAd() || !Number.isFinite(t)) return
    video.currentTime = Math.max(0, Math.min(t, video.duration || t))
    report()
  }

  function report() {
    if (closed) return
    if (!sameVideo()) return detach()
    const ad = rifflineAd()
    const current = rifflineVideo()
    if (ad || !current || current.error || !current.readyState) {
      progress(ad ? 'ad' : !current ? 'loading' : current.error ? 'error' : 'player')
      if (!ad && current) video = current
      sheet?.tick(current, ad || split)
      return
    }
    video = current
    if (waiting) {
      waiting = false
      if (target > 0) video.currentTime = Math.min(target, video.duration || target)
      blocked = setTimeout(manualPlay, 2500)
    }
    stage = undefined
    const state = {
      type: 'state', time: video.currentTime,
      playing: !video.paused && !video.ended && !video.seeking && video.readyState >= 3,
      speed: video.playbackRate, volume: video.volume, muted: video.muted,
    }
    if (state.playing) clearTimeout(blocked)
    if (!last || Object.keys(state).some(key => last[key] !== state[key])) {
      last = state
      port.postMessage(state)
    }
    sheet?.tick(video, split)
  }

  port.onDisconnect.addListener(leave)
  port.onMessage.addListener(message => {
    if (closed) return
    const { type, value } = message
    if (type === 'init' && !videoId) {
      videoId = message.videoId
      target = message.start
      if (!sameVideo()) return detach()
      port.postMessage({ type: 'attached' })
      window.addEventListener('pagehide', leave)
      timer = setInterval(report, 80)
      report()
      sheet = createRifflineSheet(seek, () => port.postMessage({ type: 'return' }), detach,
        () => port.postMessage({ type: 'split', bounds: {
          left: screen.availLeft, top: screen.availTop, width: screen.availWidth, height: screen.availHeight,
        } }), false, value => port.postMessage({ type: 'offset', value }))
      return
    }
    if (type === 'layout') {
      split = message.split
      return
    }
    if (type === 'disconnect') return stop(true)
    if (type === 'score') {
      sheet?.update(value)
      return
    }
    if (type === 'offset') {
      sheet?.setOffset(value)
      return
    }
    if (type === 'ping') {
      if (document.hidden) report()
      return
    }
    if (!video || !sameVideo() || rifflineAd() || rifflineVideo() !== video) return
    // A preload=none video can need play() to obtain its first metadata.
    switch (type) {
      case 'play':
        clearTimeout(blocked)
        video.play().catch(error => {
          if (error.name === 'NotAllowedError') manualPlay()
          else if (error.name !== 'AbortError' && !closed) progress('error')
        })
        break
      case 'pause': clearTimeout(blocked); video.pause(); break
      case 'seek': return seek(value)
      case 'rate': video.playbackRate = value; break
      case 'volume': video.volume = value; break
      case 'mute':
        if (originalMute === undefined) originalMute = video.muted
        video.muted = value
        break
    }
    report()
  })
})
