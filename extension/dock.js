// Lay out the page around YouTube's native player. Never reparent the video
// element or the player itself. YouTube can replace both as the page loads.
function createRifflineDock(host) {
  const style = document.createElement('style')
  style.textContent = `
    :is(.riffline-columns, .riffline-stacked) > #riffline-sheet {
      display: block; min-width: 0; width: 100%; margin: 12px 0;
      align-self: start; box-sizing: border-box;
    }
    :is(.riffline-columns, .riffline-stacked) > #riffline-sheet[hidden] { display: none !important }
    @media (min-width: 880px) {
      .riffline-columns:has(> #riffline-sheet:not([hidden])) {
        display: grid !important; grid-template-columns: minmax(480px, 48fr) minmax(0, 52fr);
        align-items: start; gap: 16px 20px; width: calc(100% - 36px) !important;
        margin-inline: auto !important; box-sizing: border-box;
      }
      .riffline-columns > :is(#primary, #movie_player) {
        grid-column: 1; grid-row: 1 / 3; min-width: 0 !important;
        width: 100% !important; max-width: 100% !important; margin-inline: 0 !important;
        padding-inline: 0 !important; box-sizing: border-box;
      }
      .riffline-columns > #riffline-sheet { grid-column: 2; grid-row: 1 }
      .riffline-columns > #secondary { grid-column: 2; grid-row: 2; max-width: 100%; box-sizing: border-box }
    }
    @media (max-width: 879px) {
      .riffline-columns:has(> #riffline-sheet:not([hidden])) { display: block !important }
    }
  `
  let columns, layout
  function reset() {
    if (columns) columns.classList.remove(layout)
  }
  function mount(movie) {
    if (!movie?.isConnected) return
    const watch = movie.closest('ytd-watch-flexy')
    const primary = watch?.querySelector('#primary')
    // During initial hydration the player can be a temporary placeholder.
    if (!primary && movie.parentElement !== document.body) return
    const small = innerWidth < 1000 || (primary && !primary.contains(movie))
    const anchor = (small && primary?.querySelector('#player')) || primary || movie
    const target = anchor.parentElement
    const next = small ? 'riffline-stacked' : 'riffline-columns'
    if (target !== columns || next !== layout) {
      reset()
      columns = target
      layout = next
      columns.classList.add(layout)
    }
    if (!style.isConnected) document.head.append(style)
    if (anchor.nextElementSibling !== host) anchor.after(host)
  }
  return {
    mount,
    destroy() {
      reset()
      style.remove()
    },
  }
}

// A normal YouTube tab has no score in the extension's session storage.
async function resumeRiffline() {
  const currentId = () => location.pathname === '/watch' && new URLSearchParams(location.search).get('v')
  const videoId = currentId()
  const send = message => (globalThis.browser ?? chrome).runtime.sendMessage(message).catch(() => undefined)
  const data = await send({ type: 'here-load', videoId })
  if (!data || currentId() !== videoId) return
  const { score, origin, start } = data
  let video, timer, last = start, saved = start, waiting = true, stopped = false
  const sheet = createRifflineSheet(seek, back, dismiss, null, true,
    value => void send({ type: 'here-offset', value }))
  sheet.update(score)

  function seek(t) {
    if (video && !rifflineAd() && currentId() === videoId && Number.isFinite(t)) {
      video.currentTime = Math.max(0, Math.min(t, video.duration || t))
    }
  }

  function save() {
    if (saved === last) return
    saved = last
    void send({ type: 'here-time', start: last })
  }

  function leave() {
    stopped = true
    clearInterval(timer)
    sheet.destroy()
    window.removeEventListener('pagehide', leave)
    document.removeEventListener('yt-navigate-finish', tick)
    save()
  }

  function back() {
    if (stopped) return
    if (video?.readyState && !rifflineAd()) last = video.currentTime
    const url = new URL('/', origin)
    url.searchParams.set('v', videoId)
    url.searchParams.set('piste', score.partId)
    if (score.guided) url.searchParams.set('cases', 'video')
    if (score.lyrics) url.searchParams.set('paroles', '1')
    url.searchParams.set('t', String(last))
    url.searchParams.set('decalage', String(Math.round(score.offset * 1000)))
    dismiss()
    location.replace(url.href)
  }

  function dismiss() {
    leave()
    void send({ type: 'here-clear' })
  }

  function tick() {
    if (stopped) return
    if (currentId() !== videoId) return dismiss()
    const ad = rifflineAd()
    video = rifflineVideo()
    if (!ad && video?.readyState && !video.error) {
      if (waiting && start > 0) seek(start)
      waiting = false
      last = Math.min(900, video.currentTime)
      if (video.paused || video.seeking || Math.abs(last - saved) >= 1) save()
    }
    sheet.tick(video, ad)
  }
  timer = setInterval(tick, 70)
  window.addEventListener('pagehide', leave)
  document.addEventListener('yt-navigate-finish', tick)
  tick()
}

void resumeRiffline()
