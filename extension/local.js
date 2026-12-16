(() => {
  // The manifest restricts this script to the exact Riffline hosts and ports.
  let active
  let here

  function send(videoId, detail) {
    window.postMessage({ source: 'riffline-extension', videoId, ...detail }, location.origin)
  }

  function disconnect() {
    if (!active) return
    clearInterval(active.heartbeat)
    active.port.postMessage({ type: 'disconnect' })
    active = undefined
  }

  document.addEventListener('click', event => {
    const button = event.target.closest?.('button[data-riffline-open], button[data-riffline-split], button[data-riffline-here]')
    if (!event.isTrusted || !button || button.disabled) return
    if (button.dataset.rifflineHere) {
      here = { videoId: button.dataset.rifflineHere, start: Number(button.dataset.start), until: performance.now() + 1500 }
      return
    }
    const bounds = { left: screen.availLeft, top: screen.availTop, width: screen.availWidth, height: screen.availHeight }
    if (active && button.dataset.rifflineSplit === '') {
      active.port.postMessage({ type: 'split', bounds })
      return
    }
    const videoId = button.dataset.rifflineOpen || button.dataset.rifflineSplit
    const start = Number(button.dataset.start || 0)
    if (!/^[\w-]{11}$/.test(videoId) || !Number.isFinite(start)) return
    disconnect()
    const port = chrome.runtime.connect({ name: 'riffline' })
    // A background video tab can have throttled timers, especially when muted.
    // Ask for its actual clock from the visible score. When paused, only keep
    // the worker connection alive, without running a playback clock locally.
    let nextHeartbeat = Date.now() + 20000
    const heartbeat = setInterval(() => {
      if ((!document.hidden && active?.playing) || Date.now() >= nextHeartbeat) {
        port.postMessage({ type: 'ping' })
        nextHeartbeat = Date.now() + 20000
      }
    }, 80)
    active = { videoId, port, heartbeat, playing: false }
    port.onMessage.addListener(message => {
      if (active?.port !== port) return
      if (message.type === 'state') active.playing = message.playing
      if (message.type === 'progress') active.playing = false
      send(videoId, message)
    })
    port.onDisconnect.addListener(() => {
      clearInterval(heartbeat)
      if (active?.port !== port) return
      active = undefined
      send(videoId, { type: 'closed' })
    })
    port.postMessage({ type: 'open', videoId, start: Math.max(0, Math.min(900, start)),
      bounds: button.hasAttribute('data-riffline-split') ? bounds : undefined })
  }, true)

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return
    const message = event.data
    if (message?.source !== 'riffline') return
    const { type, value } = message
    if (type === 'open-here' && here && here.videoId === message.videoId && performance.now() < here.until) {
      const { videoId, start } = here
      here = undefined
      const failed = () => send(videoId, { type: 'here-error' })
      try {
        (globalThis.browser ?? chrome).runtime.sendMessage({ type, videoId, start, score: value })
          .then(ok => { if (!ok) failed() }, failed)
      } catch { failed() }
      return
    }
    if (!active || message.videoId !== active.videoId) return
    if (type === 'disconnect') return disconnect()
    if (type === 'play' || type === 'pause' || type === 'focus' || type === 'retry') return active.port.postMessage({ type })
    // Both the linked tab and same-tab view validate notation in the worker.
    if (type === 'score' && Array.isArray(value?.bars)) return active.port.postMessage({ type, value })
    if (type === 'mute' && typeof value === 'boolean') return active.port.postMessage({ type, value })
    if (type === 'offset' && Number.isInteger(value) && Math.abs(value) <= 5000) return active.port.postMessage({ type, value })
    if (!Number.isFinite(value)) return
    if (type === 'seek' || type === 'volume' || type === 'rate') {
      const max = type === 'seek' ? 900 : type === 'rate' ? 2 : 1
      active.port.postMessage({ type, value: Math.min(max, Math.max(type === 'rate' ? .25 : 0, value)) })
    }
  })

  window.addEventListener('pagehide', () => {
    if (!active) return
    clearInterval(active.heartbeat)
    active.port.disconnect()
    active = undefined
  })
  document.documentElement.dataset.rifflineSync = '1'
  document.documentElement.dataset.rifflineVersion = chrome.runtime.getManifest().version
  window.dispatchEvent(new Event('riffline-ready'))
})()
