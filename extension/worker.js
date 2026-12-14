if (typeof importScripts === 'function') importScripts('split.js')

// Firefox runs the background scripts in an event page and exposes the
// promise-based WebExtensions API under browser.
const api = globalThis.browser ?? chrome
const senderOrigin = sender => sender.origin ?? (sender.url && new URL(sender.url).origin)

const localHosts = api.runtime.getManifest().content_scripts.find(script => script.js.includes('local.js')).include_globs
const isRiffline = origin => localHosts.includes(origin + '/*')
const isTime = value => Number.isFinite(value) && value >= 0 && value <= 900

// For same-tab navigation the local document goes away. Keep only the
// selected notation and playhead, scoped to this tab for this browser session.
const session = api.storage.session
const sheetKey = id => 'sheet.' + id
const timeKey = id => 'time.' + id
const clearSheet = id => session.remove([sheetKey(id), timeKey(id)])
api.tabs.onRemoved.addListener(id => { void clearSheet(id) })

async function sameTab(message, sender) {
  const id = sender.tab.id
  const sheet = sheetKey(id), time = timeKey(id)
  const { type, videoId, score, start } = message
  if (type === 'open-here') {
    if (!isRiffline(senderOrigin(sender)) || !/^[\w-]{11}$/.test(videoId) || !isTime(start) ||
        !Array.isArray(score?.bars) || !score.bars.length || !Array.isArray(score.chords) ||
        !Array.isArray(score.strings) || score.strings.length !== 6 || !(score.seconds > 0)) return false
    await session.set({ [sheet]: { videoId, score, origin: senderOrigin(sender) }, [time]: start })
    try {
      await api.tabs.update(id, { url: 'https://www.youtube.com/watch?v=' + videoId + '&t=' + Math.floor(start) + 's' })
      return true
    } catch {
      await clearSheet(id)
      return false
    }
  }
  if (senderOrigin(sender) !== 'https://www.youtube.com') return false
  if (type === 'here-clear') return clearSheet(id)
  if (type === 'here-time' && isTime(start)) return session.set({ [time]: start })
  if (type === 'here-load') {
    const data = await session.get([sheet, time])
    if (!data[sheet]) return null
    if (data[sheet].videoId !== videoId) {
      await clearSheet(id)
      return null
    }
    return { ...data[sheet], start: data[time] || 0 }
  }
}

api.runtime.onMessage.addListener((message, sender, respond) => {
  if (!sender.tab || sender.frameId !== 0 || !message?.type) return
  sameTab(message, sender).then(respond, () => respond(false))
  return true
})

// The trusted click owns a single pair of tabs, even if YouTube reloads.
api.runtime.onConnect.addListener(local => {
  const sender = local.sender
  if (local.name !== 'riffline' || !sender?.tab || sender.frameId !== 0 ||
      !isRiffline(senderOrigin(sender))) {
    local.disconnect()
    return
  }
  const localId = sender.tab.id
  let videoId, tabId, start, remote, retry, deadline, score, layout
  let split = false
  let stopped = false
  let attached = false
  let leaving = false
  const removed = id => { if (id === tabId || id === localId) close() }
  const updated = (id, info) => {
    if (id === tabId && info.status === 'complete' && !attached) reconnect()
  }
  const progress = stage => local.postMessage({ type: 'progress', stage })
  const setLayout = (active, error) => {
    if (stopped) return
    split = active
    local.postMessage({ type: 'layout', split, error })
    if (attached) remote.postMessage({ type: 'layout', split })
  }

  function close() {
    if (stopped) return
    stopped = true
    clearTimeout(retry)
    api.tabs.onRemoved.removeListener(removed)
    api.tabs.onUpdated.removeListener(updated)
    layout?.restore()
    remote?.disconnect()
    local.disconnect()
  }

  function reconnect() {
    if (stopped || leaving) return
    deadline = Date.now() + 10000
    progress('opening')
    connect()
  }

  function connect() {
    if (stopped || leaving) return
    clearTimeout(retry)
    attached = false
    const previous = remote
    remote = undefined
    previous?.disconnect()
    if (Date.now() >= deadline) return progress('access')
    const port = remote = api.tabs.connect(tabId, { name: 'riffline-video', frameId: 0 })
    // tabs.create may return before document_start. Bound even an unanswered
    // port, and never let a late response from an earlier document take over.
    retry = setTimeout(connect, 1500)
    port.onDisconnect.addListener(() => {
      void api.runtime.lastError
      if (stopped || remote !== port) return
      clearTimeout(retry)
      remote = undefined
      if (leaving) return close()
      if (attached) {
        deadline = Date.now() + 10000
        progress('opening')
      }
      attached = false
      retry = setTimeout(connect, 250)
    })
    port.onMessage.addListener(message => {
      if (stopped || remote !== port) return
      switch (message.type) {
        case 'attached':
          clearTimeout(retry)
          attached = true
          progress('loading')
          port.postMessage({ type: 'layout', split })
          if (score) port.postMessage(score)
          break
        case 'split':
          layout.toggle(message.bounds)
          break
        case 'return':
          api.tabs.update(localId, { active: true }).catch(close)
          break
        case 'state':
          if (Number.isFinite(message.time)) start = Math.min(900, Math.max(0, message.time))
          local.postMessage(message)
          break
        case 'progress':
        case 'blocked':
          local.postMessage(message)
          break
        case 'closed':
          close()
      }
    })
    port.postMessage({ type: 'init', videoId, start })
  }

  local.onDisconnect.addListener(close)
  api.tabs.onRemoved.addListener(removed)
  api.tabs.onUpdated.addListener(updated)
  local.onMessage.addListener(message => {
    if (stopped || leaving) return
    if (message.type === 'disconnect') {
      // Let the content script restore the original sound before it detaches.
      leaving = true
      if (attached) {
        remote.postMessage({ type: 'disconnect' })
        retry = setTimeout(close, 1000)
      } else close()
      return
    }
    if (message.type === 'focus') {
      if (tabId) api.tabs.update(tabId, { active: true }).catch(close)
      return
    }
    if (message.type === 'retry') {
      if (tabId) reconnect()
      return
    }
    if (message.type === 'split') return layout?.toggle(message.bounds)
    if (message.type === 'score') score = message
    if (message.type !== 'open') {
      if (attached) remote.postMessage(message)
      return
    }
    if (videoId || !/^[\w-]{11}$/.test(message.videoId) || !isTime(message.start)) return
    videoId = message.videoId
    start = message.start
    const url = 'https://www.youtube.com/watch?v=' + videoId + '&t=' + Math.floor(start) + 's'
    // A direct split must keep Riffline visible while Chrome detaches the
    // new tab, and keep it active when the two tabs are reunited.
    api.tabs.create({ url, openerTabId: localId, active: !message.bounds }).then(tab => {
      if (stopped) return
      tabId = tab.id
      layout = createRifflineSplit(localId, tabId, setLayout)
      if (message.bounds) layout.toggle(message.bounds)
      reconnect()
    }).catch(close)
  })
})
