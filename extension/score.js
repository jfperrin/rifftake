// Isolated content-script world, shared by youtube.js and dock.js.
function createRifflineSheet(onSeek, onReturn, onClose, onSplit, side = false, onOffset) {
  function add(parent, tag, cls = '', text = '') {
    const node = document.createElement(tag)
    node.className = cls
    node.textContent = text
    parent?.append(node)
    return node
  }
  const host = add(null, 'div')
  host.id = 'riffline-sheet'
  host.lang = 'fr'
  const layout = side ? createRifflineDock(host) : null
  const root = host.attachShadow({ mode: 'closed' })
  add(root, 'style', '', `
    :host{all:initial;display:block;min-width:0;width:100%;margin:8px 0;container-type:inline-size;color-scheme:dark;--lime:#c1fa58;--row:18px}
    :host([hidden]){display:none!important}
    *{box-sizing:border-box}
    section{font:500 13px/1.2 system-ui,sans-serif;color:#f5f6f7;background:#191a1d;border:1px solid #34363a;border-radius:12px;padding:5px 12px 9px}
    header,strong,i{display:flex;align-items:center}
    header{gap:14px;min-height:29px;font-variant-numeric:tabular-nums}
    strong{gap:7px;letter-spacing:-.7px;font-size:17px}
    i{transform:skewX(-13deg);gap:1.5px}
    i b{background:var(--lime);width:3px;border-radius:2px}
    .part{color:#bfc2c7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
    .count{color:var(--lime);font-weight:600;white-space:nowrap}
    .count:not(:empty)::before{content:'Mesure '}
    button{cursor:pointer;background:none;color:inherit;font:inherit;border:0;padding:0;white-space:nowrap;border-radius:5px}
    button:focus-visible{outline:2px solid var(--lime);outline-offset:1px}
    .back,.split{background:#303236;padding:6px 10px;font-weight:600}
    .split{color:var(--lime);margin-right:-6px}
    .close{color:#c3c6cb;font:22px/1 Arial;width:25px;height:26px;margin-left:-9px}
    header>button:hover,.note:hover,.note.hit{color:#13170d;background:var(--lime)}
    .tab-offset{display:flex;align-items:center;background:#111215;border:1px solid #34363b;border-radius:7px;color:#c3c4ca}
    .tab-offset button{width:26px;height:26px;font-size:16px}
    .tab-offset .value{width:62px;font:500 12px/1 ui-monospace,monospace;color:#e4e6ec}
    .tab-offset .adjusted{color:var(--lime)}
    .tab-offset button:hover:enabled{color:var(--lime);background:#ffffff0d}
    .tab-offset button:disabled{opacity:.42;cursor:default}
    .lyrics{padding:6px 0 2px;text-align:center;text-wrap:balance;font-size:clamp(14px,3cqw,17px);font-weight:600;line-height:22px}
    .lyrics:empty{display:none}
    .lyrics button{max-width:100%;white-space:normal;overflow-wrap:anywhere}
    .lyrics button[aria-current]{color:var(--lime)}
    .lyrics button:hover{text-decoration:underline;text-underline-offset:3px}
    .lyrics .upcoming{display:inline-flex;align-items:baseline;gap:9px;color:#adb2bc;font-size:13px;font-weight:500}
    .upcoming time{flex:none;white-space:nowrap;font:500 12px/1 ui-monospace,monospace}
    .upcoming span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .staff{position:relative;display:flex;margin:20px 2px 0 25px;height:calc(var(--strings) * var(--row));font:600 clamp(12px,calc(var(--row) - 3px),15px)/1 ui-monospace,monospace}
    .staff:empty{display:none}
    .line,.note{position:absolute;top:calc((var(--s) + .5) * var(--row));transform:translateY(-50%)}
    .line{left:-27px;width:calc(100% + 27px);color:#abafb7;pointer-events:none;z-index:1}
    .line::after{content:'';position:absolute;left:27px;top:50%;right:0;height:1px;background:#505259}
    .bar{position:relative;flex:1;cursor:pointer;--rule:#80838a;box-shadow:inset 1px 0 var(--rule);--bg:#191a1d}
    .bar:last-child{box-shadow:inset 1px 0 var(--rule),inset -1px 0 var(--rule)}
    .active{--bg:#252b20;background:var(--bg)}
    .number,.chord{position:absolute;top:-16px;font:600 12px/1 system-ui,sans-serif}
    .number{left:3px;color:#92969f}
    .active .number,.chord:hover,.chord.hit{color:var(--lime)}
    .chord{color:#e6e9ed;transform:translateX(-50%)}
    .note{z-index:3;transform:translate(-50%,-50%);padding:1px 2px;background:var(--bg)}
    .note.review::before{content:'?';position:absolute;top:-4px;left:100%;font-size:10px;color:#ffba76}
    sup{font-size:.72em;line-height:0}
    .bend{position:absolute;bottom:calc(100% + 1px);left:50%;transform:translateX(-50%);line-height:1;color:var(--lime);background:var(--bg);white-space:nowrap;pointer-events:none}
    .cursor{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:var(--lime);box-shadow:0 0 7px #c1fa5870;z-index:2;pointer-events:none}
    .staff.roll{height:var(--roll-height);background:#1d2024}
    .staff.roll .bar{background-image:linear-gradient(to right,#ffffff17 1px,transparent 1px);background-size:var(--beat) 100%}
    .staff.roll .active{background-color:#c1fa580b}
    .key,.piano-note{position:absolute;top:calc(var(--key) * 100% / var(--keys))}
    .key{height:calc(100% / var(--keys));inset-inline:0;color:#a8afbb;pointer-events:none}
    .key.black{background:#121417}
    .key.octave{border-bottom:1px solid #52595f}
    .key span{position:absolute;right:calc(100% + 3px);top:50%;transform:translateY(-50%);font:500 10px/1 ui-monospace,monospace}
    .piano-note{height:max(2px,calc(100% / var(--keys) - 1px));overflow:hidden;background:#74d9c4;color:#101e1d;z-index:1;border-radius:3px;container:tone / size}
    .piano-note:hover,.piano-note.hit{background:var(--lime);color:#141c08}
    .piano-note span{display:none;font:650 10px/1 system-ui,sans-serif}
    @container tone (min-height:10px) and (min-width:30px){.piano-note span{display:block}}
    .staff.traced{margin-top:calc(27px + var(--curve))}
    .pitch{position:absolute;left:0;right:0;bottom:calc(100% + 20px);height:var(--curve);cursor:crosshair;background:#131518;border-radius:4px}
    .pitch svg{display:block;width:100%;height:100%;fill:none;stroke-linecap:round;stroke-linejoin:round}
    .pitch path{vector-effect:non-scaling-stroke}
    .pitch small{position:absolute;right:calc(100% + 5px);transform:translateY(-50%);font:500 10px/1 ui-monospace,monospace;color:#a8afbb}
    .pitch-head{position:absolute;inset-block:0;width:2px;margin-left:-1px;background:var(--lime);pointer-events:none}
    .pitch-head span{position:absolute;left:50%;transform:translate(-50%,-50%);width:8px;height:8px;background:var(--lime);border-radius:50%;box-shadow:0 0 0 2px #15181b}
    @container(max-width:790px){header{gap:8px;font-size:12px}.count:not(:empty)::before{content:''}.close{margin-left:-5px}.back,.split{padding:6px}.split{margin:0}}
    @container(max-width:665px){header{flex-wrap:wrap;row-gap:3px}header .part{order:1;flex:1 0 100%}.count{margin-left:auto}strong{font-size:15px}}
    @container(max-width:570px){header .part{order:0;flex:1}.split{margin-left:auto}header::after{content:'';flex-basis:100%}header>button{order:1}}
    @container(max-width:400px){header .part{order:2;flex-basis:100%}header .tab-offset{margin-left:auto}}
  `)
  if (side) add(root, 'style', '', `
    :host{margin:0}
    .side{padding:14px 18px 20px;border-radius:16px;background:#17181b}
    .side header{gap:12px;flex-wrap:nowrap;min-height:32px}
    .side header::after{display:none}
    .side strong{font-size:19px;margin-right:auto}
    .side .back{padding:8px 11px;background:#27292d;color:#eef0f3;font-size:12px}
    .side .back:hover,.transport button:hover{background:#393c40;color:var(--lime)}
    .side .close{margin:0}
    h2{margin:15px 0 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;letter-spacing:-.6px;font-size:clamp(17px,3.8cqw,22px);font-weight:680}
    .meta,.transport{display:flex;align-items:center;gap:12px;white-space:nowrap;font-variant-numeric:tabular-nums}
    .meta{color:#aaadb4;font-size:12px;min-height:18px;flex-wrap:wrap}
    .meta .part{flex:0 1 auto;min-width:0;order:0;color:#e4e6eb}
    .meta .tab-offset{margin-left:auto}
    .meta .count{margin:0}
    .meta .count:not(:empty)::before{content:'Mesure '}
    .tempo{padding-left:12px;border-left:1px solid #44474d}
    .transport{gap:8px;margin:12px 0 2px;padding:12px 0;border-block:1px solid #303236;color:#c3c6cb}
    .transport button{display:grid;place-items:center;width:27px;height:32px}
    .transport .play{width:37px;height:37px;border-radius:50%;background:var(--lime);color:#152008}
    .transport .play:hover{background:#d7ff8b;color:#152008}
    .transport button::before{content:"";width:13px;height:14px;background:currentColor;clip-path:polygon(0 0,19% 0,19% 50%,100% 0,100% 100%,19% 50%,19% 100%,0 100%)}
    .next::before{transform:rotate(180deg)}
    .transport .play::before{clip-path:polygon(12% 0,100% 50%,12% 100%)}
    .transport .pause::before{clip-path:polygon(0 0,36% 0,36% 100%,64% 100%,64% 0,100% 0,100% 100%,0 100%)}
    .transport :disabled{opacity:.42;cursor:default}
    time{font:500 12px/1 ui-monospace,monospace}
    .now{color:white;margin-left:4px}
    input{accent-color:var(--lime);min-width:0;width:0;flex:1;cursor:pointer;margin:0}
    select{background:#282a2e;color:#eef0f3;cursor:pointer;border:none;border-radius:6px;padding:7px 4px;font:600 12px system-ui}
    .side .staff{margin:36px 2px 0 29px;font-size:clamp(14px,calc(var(--row) - 6px),18px)}
    .side .staff+.staff{margin-top:42px}
    .side .staff.traced{margin-top:calc(38px + var(--curve))}
    .side .pitch{bottom:calc(100% + 27px)}
    .side .bar{--bg:#17181b;--rule:#64666e}
    .side .active{--bg:#242b20}
    .side .number,.side .chord{top:-23px;font-size:14px}
    .side .number{font:12px/18px ui-monospace,monospace}
    .side .line::after{background:#585b62}
    .side .note{padding:2px 3px}
    .side .cursor{border-radius:2px;box-shadow:0 0 8px #c1fa5860}
    @container(max-width:520px){.meta{gap:6px}.meta .count:not(:empty)::before{content:""}.tempo{padding-left:6px}}
    @container(max-width:455px){.side{padding:10px 12px 14px}.transport{gap:5px}.side header{gap:6px}.side strong{font-size:16px}}
    @container(max-width:400px){.meta .count{margin-left:auto}.meta .tab-offset{order:1;margin:0}}
  `)
  const panel = add(root, 'section', side ? 'side' : '')
  panel.setAttribute('aria-label', 'Tablature synchronisée')
  const header = add(panel, 'header')
  const brand = add(header, 'strong')
  const logo = add(brand, 'i')
  for (const height of [7, 14, 19, 11, 6]) add(logo, 'b').style.height = height + 'px'
  add(brand, 'span', '', 'Riffline')
  const title = side && add(panel, 'h2')
  const meta = side ? add(panel, 'div', 'meta') : header
  const part = add(meta, 'span', 'part', 'Préparation de la tablature…')
  const tempo = side && add(meta, 'span', 'tempo')
  const offset = add(meta, 'div', 'tab-offset')
  offset.setAttribute('role', 'group')
  offset.setAttribute('aria-label', 'Décalage de la tablature')
  offset.onkeydown = e => e.stopPropagation()
  function adjustment(text, label, step) {
    const button = add(offset, 'button', '', text)
    button.title = label
    button.setAttribute('aria-label', label)
    button.onclick = () => {
      if (finished || host.hidden || !score) return
      const ms = step ? Math.max(-5000, Math.min(5000, offsetMs + step)) : 0
      if (ms === offsetMs) return
      setOffset(ms)
      onOffset(ms)
    }
    return button
  }
  const earlier = adjustment('−', 'Avancer la tablature de 50 ms', -50)
  const reset = adjustment('0 ms', 'Réinitialiser le décalage', 0)
  reset.className = 'value'
  reset.setAttribute('aria-live', 'polite')
  const later = adjustment('+', 'Retarder la tablature de 50 ms', 50)
  const count = add(meta, 'span', 'count')
  if (!side && onSplit) add(header, 'button', 'split', 'Deux fenêtres').onclick = () => onSplit()
  add(header, 'button', 'back', 'Retour à Riffline').onclick = () => onReturn()
  const close = add(header, 'button', 'close', '×')
  close.setAttribute('aria-label', 'Fermer')
  close.onclick = () => onClose()
  const controls = side && transport()
  const lyrics = add(panel, 'div', 'lyrics')
  lyrics.setAttribute('role', 'group')
  lyrics.setAttribute('aria-label', 'Paroles')
  lyrics.onkeydown = e => e.stopPropagation()
  const chart = add(panel, 'div')
  const cursor = add(null, 'div', 'cursor')
  const head = add(null, 'div', 'pitch-head')
  const dot = add(head, 'span')
  let score, pitch, page, width, active, finished, fitted, room, rows, media
  let offsetMs = 0
  const visible = new Map()
  const marks = []
  const allowed = () => !finished && !host.hidden && media?.isConnected && !media.error &&
    !media.closest('.ad-showing, .ad-interrupting')
  const clock = t => [Math.floor(t / 60), Math.floor(t % 60)].map(n => String(n).padStart(2, '0')).join(':')
  const mediaTime = t => Math.max(0, Math.min(score.duration, t + score.offset))
  const seek = t => {
    if (!finished && !host.hidden && (!side || allowed())) {
      onSeek(mediaTime(t))
    }
  }

  function setOffset(ms) {
    if (!score || !Number.isInteger(ms) || Math.abs(ms) > 5000) return
    offsetMs = ms
    score.offset = ms / 1000
    host.dataset.offset = String(ms)
    reset.textContent = (ms > 0 ? '+' : '') + ms + ' ms'
    reset.classList.toggle('adjusted', ms !== 0)
    earlier.disabled = ms <= -5000
    later.disabled = ms >= 5000
    if (media) tick(media, false)
  }

  function transport() {
    const row = add(panel, 'div', 'transport')
    row.onkeydown = e => e.stopPropagation()
    function control(tag, cls, label) {
      const el = add(row, tag, cls)
      el.title = label
      el.setAttribute('aria-label', label)
      el.disabled = true
      return el
    }
    const prev = control('button', 'previous', 'Mesure précédente')
    const play = control('button', 'play', 'Lire')
    const next = control('button', 'next', 'Mesure suivante')
    const now = add(row, 'time', 'now', '00:00')
    const slider = control('input', '', 'Position de lecture')
    slider.type = 'range'
    slider.step = '.01'
    slider.value = '0'
    const total = add(row, 'time', '', '00:00')
    const rate = control('select', '', 'Vitesse de lecture')
    for (const speed of [.25, .5, .75, 1, 1.25, 1.5, 1.75, 2]) {
      add(rate, 'option', '', speed.toLocaleString('fr') + '×').value = speed
    }
    rate.value = '1'
    const jump = step => seek((Number(host.dataset.bar) - 1 + step) * score.seconds)
    prev.onclick = () => jump(-1)
    next.onclick = () => jump(1)
    play.onclick = () => {
      if (!allowed()) return
      if (media.paused) media.play().catch(() => { play.title = 'Lancer la lecture dans la vidéo' })
      else media.pause()
    }
    rate.onchange = () => { if (allowed()) media.playbackRate = Number(rate.value) }
    slider.oninput = () => { if (allowed()) onSeek(slider.valueAsNumber) }
    return (index, time) => {
      const ready = allowed()
      prev.disabled = !ready || index === 0
      next.disabled = !ready || index === score.bars.length - 1
      play.disabled = slider.disabled = rate.disabled = !ready
      const playing = ready && !media.paused && !media.ended
      if (play.classList.contains('pause') !== playing) {
        play.classList.toggle('pause', playing)
        play.title = playing ? 'Pause' : 'Lire'
        play.setAttribute('aria-label', play.title)
      }
      if (now.textContent !== clock(time)) now.textContent = clock(time)
      if (Number(slider.max) !== score.duration) {
        total.textContent = clock(score.duration)
        slider.max = score.duration
      }
      if (!slider.matches(':active')) slider.value = time
      if (ready && !rate.matches(':focus')) rate.value = String(media.playbackRate)
    }
  }

  // Use the media clock even after a seek or a speed change. A gap between
  // words clears the highlight without rebuilding the rest of the line.
  let cue, preview, singing
  function showLyrics(t) {
    const line = score.lyrics?.find(item => t < item.end)
    const next = line && t < line.start ? clock(mediaTime(line.start)) : ''
    if (cue !== line || preview !== next) {
      cue = line
      preview = next
      singing = undefined
      lyrics.replaceChildren()
      if (!line) return
      if (next) {
        const button = add(lyrics, 'button', 'upcoming')
        add(button, 'time', '', next)
        add(button, 'span', '', line.text)
        button.setAttribute('aria-label', 'Paroles à ' + next + ' · ' + line.text)
        button.title = 'Aller aux prochaines paroles'
        button.onclick = () => seek(line.start)
      } else {
        for (const item of line.words?.length ? line.words : [line]) {
          if (lyrics.firstChild) lyrics.append(' ')
          const button = add(lyrics, 'button', '', item.text)
          button.onclick = () => seek(item.start)
        }
      }
    }
    if (!line || next) return
    const index = line.words?.length ? line.words.findIndex(word => word.start <= t && t < word.end) : 0
    const current = lyrics.children[index]
    if (current !== singing) {
      singing?.removeAttribute('aria-current')
      singing = current
      singing?.setAttribute('aria-current', 'true')
    }
  }

  // Keep the panel outside the player, even when YouTube moves it into theatre mode.
  function mount(movie) {
    const watch = movie?.closest('ytd-watch-flexy') || document.querySelector('ytd-watch-flexy')
    const primary = watch?.querySelector('#primary-inner') || watch?.querySelector('#primary')
    const anchor = primary ? primary.querySelector('#player') : movie?.closest('#player') || movie
    if (anchor) {
      if (anchor.nextElementSibling !== host) anchor.after(host)
    } else if (primary && primary.firstElementChild !== host) primary.prepend(host)
  }

  // Reserve space for rapid attacks. Seeking and the cursor share this map.
  function interpolate(value, a, b) {
    if (value < a[0]) return b[0]
    for (let i = 1; i < a.length; i++) {
      if (value < a[i]) return b[i-1] + (value-a[i-1]) * (b[i]-b[i-1]) / (a[i]-a[i-1])
    }
    return b[b.length - 1]
  }
  function drawBar(staff, index, size) {
    const { bars, seconds, chords } = score
    const notes = bars[index], start = index * seconds
    const bar = add(staff, 'div', 'bar')
    add(bar, 'span', 'number', index + 1)
    const times = [...new Set(notes.map(n => n.time))].sort((a, b) => a - b)
    const gap = Math.min(side ? 38 : 32, (size - 30) / Math.max(1, times.length - 1))
    const slots = [0]
    for (const [i, t] of times.entries()) {
      const min = i ? slots[i] + gap : 15
      slots.push(Math.min(size - 15 - (times.length - i - 1) * gap, Math.max(min, (t-start) * size / seconds)))
    }
    slots.push(size)
    const clock = [start, ...times, start + seconds]
    const x = t => interpolate(t, clock, slots)
    const timeAt = px => interpolate(px, slots, clock)
    visible.set(index, { bar, x, timeAt })
    bar.onclick = e => seek(timeAt(e.clientX - bar.getBoundingClientRect().left))
    function mark(cls, text, t, end, left) {
      const node = add(bar, 'button', cls, text)
      node.style.left = left + 'px'
      node.onclick = e => { e.stopPropagation(); seek(t) }
      marks.push({ node, t, end })
      return node
    }
    let right = 28
    for (const chord of chords) {
      if (chord.time < start || chord.time >= start + seconds) continue
      const half = chord.name.length * 4 + 4
      const left = Math.max(right + half, x(chord.time))
      if (left + half <= size) {
        mark('chord', chord.name, chord.time, chord.end, left)
        right = left + half + 6
      }
    }
    for (const n of notes) {
      const node = mark('note', n.muted ? 'x' : n.fret, n.time, n.time + Math.max(.09, n.duration), x(n.time))
      node.style.setProperty('--s', n.string)
      node.setAttribute('aria-label', 'Corde ' + (n.string + 1) + (n.muted ? ' étouffée' : ', case ' + n.fret))
      if (n.review === 'jump') {
        node.classList.add('review')
        node.title = 'Grand saut de case à vérifier'
        node.setAttribute('aria-label', node.getAttribute('aria-label') + ' · ' + node.title)
      }
      if (gap < 21) node.style.fontSize = '11px'
      else if (side && gap < 28) node.style.fontSize = '14px'
      const sign = { bend: n.release ? '⤴↘' : '⤴', slide: n.down ? '↘' : '↗', hammer: 'h', pull: 'p' }[n.technique]
      if (n.technique === 'bend') {
        node.title = ['Bend', n.amount, n.release ? 'puis relâché' : ''].filter(Boolean).join(' ')
        node.setAttribute('aria-label', node.getAttribute('aria-label') + ' · ' + node.title)
        add(node, 'sup', 'bend', sign + (gap >= 32 && n.amount ? ' ' + n.amount : ''))
      } else if (sign && gap >= (side ? 34 : 27)) add(node, 'sup', '', sign)
    }
  }

  const names = ['Do', 'Do♯', 'Ré', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si']
  const noteName = midi => names[midi % 12] + (Math.floor(midi / 12) - 1)

  // Both rows use the same vertical scale. Include notes held from an
  // earlier page, even when their attacks are outside the visible measures.
  function pianoRange(first, end) {
    const notes = score.notes.filter(n => n.time < end * score.seconds && n.time + n.duration > first * score.seconds &&
      Number.isInteger(n.midi) && n.midi >= 0 && n.midi <= 127)
    let low = 127, high = 0
    for (const n of notes) {
      low = Math.min(low, n.midi)
      high = Math.max(high, n.midi)
    }
    if (!notes.length) return { notes, top: 71, keys: 12 }
    const pad = Math.max(1, Math.ceil((11 - high + low) / 2))
    const top = Math.min(127, high + pad)
    return { notes, top, keys: top - Math.max(0, low - pad) + 1 }
  }

  function drawPiano(staff, first, end, size, { notes, top, keys }) {
    staff.classList.add('roll')
    staff.style.setProperty('--keys', keys)
    staff.style.setProperty('--beat', 100 / score.beats + '%')
    for (let i = 0; i < keys; i++) {
      const midi = top - i
      const row = add(staff, 'span', 'key')
      row.style.setProperty('--key', i)
      if ([1, 3, 6, 8, 10].includes(midi % 12)) row.classList.add('black')
      if (midi % 12 === 0) row.classList.add('octave')
      if (midi % 12 === 0 || (keys <= 46 && midi % 12 === 7)) add(row, 'span', '', noteName(midi))
    }
    const from = first * score.seconds, to = end * score.seconds
    const scale = size / score.seconds
    for (const n of notes) {
      const start = Math.max(from, n.time), stop = Math.min(to, n.time + n.duration)
      if (stop <= start) continue
      const button = add(staff, 'button', 'piano-note')
      const name = noteName(n.midi)
      add(button, 'span', '', name)
      button.setAttribute('aria-label', name)
      button.title = name + ' · ' + Math.round(n.duration * 1000) + ' ms'
      button.style.setProperty('--key', top - n.midi)
      button.style.left = (start - from) * scale + 'px'
      button.style.width = Math.min((to - start) * scale, Math.max(3, (stop - start) * scale - 1)) + 'px'
      button.onclick = () => seek(n.time)
      marks.push({ node: button, t: start, end: stop })
    }
  }

  // Keep all measured heights, even for notes missed by transcription.
  // The score supplies colour only, never synthetic pitch samples.
  function preparePitch({ pitch, bars }) {
    if (!(pitch?.step > 0) || !pitch.values?.length) return
    const { values, step, start = 0 } = pitch
    const frame = t => (t - start) / step
    const bends = new Uint8Array(values.length)
    for (const bar of bars) for (const n of bar) {
      if (n.technique !== 'bend' || n.muted) continue
      const low = (n.midi - 1) * 10
      const high = ((n.targetMidi ?? n.midi + 2) + 1) * 10
      const end = Math.min(values.length, Math.ceil(frame(n.time + n.duration)))
      for (let j = Math.max(0, Math.ceil(frame(n.time))); j < end; j++) {
        if (values[j] >= low && values[j] <= high) bends[j] = 1
      }
    }
    return { samples: values, bends, frame, time: i => start + i * step }
  }

  // The trace and fret numbers use the same non-linear clock within
  // each measure. Build the paths only on a page or layout change.
  function drawPitch(staff, first, end, size) {
    const { samples, bends, frame, time } = pitch
    const start = Math.max(0, Math.ceil(frame(first * score.seconds)))
    const stop = Math.min(samples.length, Math.ceil(frame(end * score.seconds)))
    let low = Infinity, high = -Infinity
    for (let i = start; i < stop; i++) if (samples[i]) {
      low = Math.min(low, samples[i] / 10)
      high = Math.max(high, samples[i] / 10)
    }
    if (low > high) return
    const bottom = Math.floor(low + .15), top = Math.max(bottom + 1, Math.ceil(high - .15))
    const y = midi => 100 * (top + .4 - midi) / (top - bottom + .8)
    staff.classList.add('traced')
    const lane = add(null, 'div', 'pitch')
    staff.prepend(lane)
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 ' + (size * (end - first)) + ' 100')
    svg.setAttribute('preserveAspectRatio', 'none')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', 'Hauteur mesurée, bends en vert')
    lane.append(svg)
    function path(d, color, weight) {
      const line = document.createElementNS(svg.namespaceURI, 'path')
      line.setAttribute('d', d)
      line.setAttribute('stroke', color)
      line.setAttribute('stroke-width', weight)
      svg.append(line)
    }
    let grid = ''
    for (let j = first; j < end; j++) {
      const left = size * (j - first)
      visible.get(j).trace = { lane, y, left, start, stop }
      grid += 'M' + left + ' 0V100'
    }
    const interval = Math.ceil((top - bottom) / 2)
    for (let key = bottom; key <= top; key += interval) {
      add(lane, 'small', '', noteName(key)).style.top = y(key) + '%'
      grid += 'M0 ' + y(key) + 'H' + size * (end - first)
    }
    path(grid, '#303338', 1)
    const paths = ['', '']
    let previous = '', last
    for (let i = start; i < stop; i++) {
      if (!samples[i]) { previous = ''; continue }
      const t = time(i), j = Math.min(end - 1, Math.max(first, Math.floor(t / score.seconds)))
      const { trace, x } = visible.get(j)
      const point = (trace.left + x(t)).toFixed(2) + ' ' + y(samples[i] / 10).toFixed(2)
      const kind = bends[i]
      if (!previous || Math.abs(samples[i] - samples[i-1]) > 9) paths[kind] += 'M' + point
      else paths[kind] += (last === kind ? '' : 'M' + previous) + 'L' + point
      last = kind
      previous = point
    }
    path(paths[0], '#a6c4df', 1.8)
    path(paths[1], 'var(--lime)', 2.4)
    lane.onclick = e => {
      const rect = lane.getBoundingClientRect()
      const pos = (e.clientX - rect.left) / rect.width * (end - first)
      const j = Math.min(end - first - 1, Math.max(0, Math.floor(pos)))
      seek(visible.get(first + j).timeAt((pos - j) * size))
    }
  }

  function tick(video, hidden) {
    if (finished) return
    media = hidden ? null : video
    if (host.hidden !== !!hidden) host.hidden = !!hidden
    if (hidden) return
    const movie = video?.closest('#movie_player') || document.getElementById('movie_player')
    if (layout) layout.mount(movie)
    else mount(movie)
    if (!host.isConnected || !score?.bars?.length || !(score.seconds > 0)) return
    const elapsed = video?.currentTime || 0
    // Keep an exact seek to a word onset on its boundary after subtracting the offset.
    const time = Math.round((elapsed - score.offset) * 1e6) / 1e6
    const index = Math.max(0, Math.min(score.bars.length - 1, Math.floor((time + .00001) / score.seconds)))
    if (side) controls(index, elapsed)
    showLyrics(video?.ended ? Infinity : time)
    const w = Math.max(80, panel.clientWidth - (side ? (host.clientWidth <= 455 ? 55 : 67) : 51))
    const perRow = Math.max(1, Math.min(side ? 3 : 5, Math.floor(w / (side ? 210 : 245))))
    const lines = side && innerHeight >= 640 && score.bars.length > perRow ? 2 : 1
    const number = Math.min(score.bars.length, perRow * lines)
    const first = Math.min(score.bars.length - number, Math.floor(index / number) * number)
    if (width !== w || first !== page || lines !== rows) {
      width = w
      page = first
      rows = lines
      marks.length = 0
      visible.clear()
      chart.replaceChildren()
      const piano = score.partId === 'piano' && pianoRange(first, first + number)
      for (let i = first; i < first + number; i += perRow) {
        const staff = add(chart, 'div', 'staff')
        const end = Math.min(i + perRow, first + number)
        const size = w / (end - i)
        if (piano) drawPiano(staff, i, end, size, piano)
        else for (const [s, label] of score.strings.entries()) add(staff, 'div', 'line', label).style.setProperty('--s', s)
        for (let j = i; j < end; j++) drawBar(staff, j, size)
        if (pitch) drawPitch(staff, i, end, size)
      }
      host.dataset.pitch = String(!!chart.querySelector('.pitch'))
      room = undefined
      host.dataset.ready = 'true'
    }
    const height = innerHeight - lyrics.offsetHeight
    const available = height - (side ? 315 : movie?.clientHeight || 0)
    if (room !== available) {
      room = available
      const space = side ? available / lines - 42 : height - host.getBoundingClientRect().top - 77
      const curve = host.dataset.pitch === 'true' ? Math.min(side ? 86 : 70, Math.max(42, Math.round(space * .32))) : 0
      host.style.setProperty('--curve', curve + 'px')
      if (score.partId === 'piano') {
        host.style.setProperty('--roll-height', Math.max(145, Math.min(side ? 260 : 200, space)) + 'px')
      } else {
        const step = Math.max(side ? 17 : 14, Math.min(side ? 32 : 20, Math.floor((space - curve) / score.strings.length)))
        host.style.setProperty('--row', step + 'px')
      }
      if (!side && !fitted && movie?.clientHeight && scrollY < 20) {
        const shift = Math.min(48, host.getBoundingClientRect().bottom + 4 - innerHeight, movie.getBoundingClientRect().top - 6)
        if (shift > 0) window.scrollBy(0, shift)
        fitted = true
      }
    }
    const current = visible.get(index)
    if (current !== active) {
      active?.bar.classList.remove('active')
      active = current
      active.bar.classList.add('active')
      active.bar.append(cursor)
      count.textContent = (index + 1) + ' / ' + score.bars.length
      host.dataset.bar = String(index + 1)
      if (current.trace) current.trace.lane.append(head)
      else head.remove()
    }
    const x = current.x(time)
    cursor.hidden = head.hidden = time < 0 || time > score.duration
    cursor.style.left = x + 'px'
    let sample
    if (current.trace) {
      const { left, y, start, stop } = current.trace
      const i = Math.round(pitch.frame(time))
      if (i >= start && i < stop && !head.hidden) sample = pitch.samples[i]
      head.style.left = left + x + 'px'
      dot.hidden = !sample
      if (sample) dot.style.top = y(sample / 10) + '%'
    }
    const note = sample ? String(sample / 10) : undefined
    if (host.dataset.pitchNote !== note) {
      if (note) host.dataset.pitchNote = note
      else delete host.dataset.pitchNote
    }
    for (const m of marks) m.node.classList.toggle('hit', time >= m.t && time < m.end)
  }

  return {
    update(data) {
      score = data
      pitch = data.partId === 'piano' ? undefined : preparePitch(data)
      page = undefined
      host.style.setProperty('--strings', data.strings.length)
      part.textContent = data.part
      if (side) {
        title.textContent = title.title = data.title || 'Tablature'
        tempo.textContent = Math.round(data.bpm || data.beats * 60 / data.seconds) + ' BPM · ' + data.beats + '/4'
      }
      setOffset(Math.round((score.offset || 0) * 1000))
    },
    setOffset,
    tick,
    destroy() { finished = true; media = null; layout?.destroy(); host.remove() },
  }
}
