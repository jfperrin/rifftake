import { Fragment, useEffect, useRef, useState } from 'react'
import { LoaderCircle, MicVocal } from 'lucide-react'
import { extractLyrics, type LyricLine } from './api'
import { clock, type Track } from './music'
import type { useParts } from './parts'

export function useLyrics(track: Track, selection: ReturnType<typeof useParts>) {
  const [enabled, show] = useState(() => {
    const query = new URLSearchParams(location.search)
    return track.kind === 'youtube' && query.get('v') === track.videoId && query.get('paroles') === '1'
  })
  const [lines, setLines] = useState<LyricLine[]>()
  const [error, fail] = useState('')
  const [retry, attempt] = useState(0)
  const id = selection.isolated?.id
  const autoStart = useRef(enabled)
  // A link to a printed tab may finish without requesting any audio stems.
  // Start separation once, leaving a later manual cancellation intact.
  useEffect(() => {
    if (!autoStart.current || !selection.ready || selection.stage) return
    autoStart.current = false
    if (enabled && !id && !selection.error) void selection.choose(selection.part, 'mixer')
  }, [enabled, id, selection.ready, selection.stage])
  useEffect(() => {
    if (!enabled || !id || lines) return
    const controller = new AbortController()
    extractLyrics(id, controller.signal).then(result => {
      if (!controller.signal.aborted) setLines(result)
    }).catch(e => {
      if (!controller.signal.aborted) fail(e.message)
    })
    return () => controller.abort()
  }, [enabled, id, lines, retry])

  function start() {
    fail('')
    show(true)
    if (!id && !selection.stage) void selection.choose(selection.part, 'mixer')
    if (error) attempt(n => n + 1)
  }

  function toggle() {
    if (enabled) {
      show(false)
      fail('')
    } else start()
    if (track.kind === 'youtube') {
      const url = new URL(location.href)
      if (enabled) url.searchParams.delete('paroles')
      else url.searchParams.set('paroles', '1')
      history.replaceState(null, '', url.href)
    }
  }

  return {
    enabled, toggle, start, error,
    lines: enabled ? lines : undefined,
    loading: enabled && !error && !lines && (!!id || !!selection.stage),
    waiting: !id,
  }
}

export type Lyrics = ReturnType<typeof useLyrics>

export function LyricsToggle({ lyrics }: { lyrics: Lyrics }) {
  return <button className="lyrics-toggle" aria-pressed={lyrics.enabled} aria-label="Paroles"
    title={lyrics.enabled ? 'Masquer les paroles' : 'Transcrire les paroles depuis la piste Voix'}
    onClick={lyrics.toggle}>
    {lyrics.loading ? <LoaderCircle className="spin" /> : <MicVocal />}<span>Paroles</span>
  </button>
}

export function LyricsLine({ lyrics, time, offset, seek }: { lyrics: Lyrics; time: number; offset: number; seek: (t: number) => void }) {
  const { lines, start, error, waiting, loading } = lyrics
  const line = lines?.find(l => time < l.end)
  return <div className="lyrics-line" role="group" aria-label="Paroles synchronisées">
    {loading ? <span role="status">{waiting ? 'En attente de la piste Voix…' : 'Transcription locale de la voix…'}</span> :
      error || !lines ? <span role="status">{error || 'Séparez les pistes pour isoler la voix.'}
        <button onClick={start}>{error ? 'Réessayer' : 'Séparer les pistes'}</button></span> :
      !lines.length ? <span>Aucune parole reconnue sur la piste Voix.</span> :
      !line ? <span>Fin des paroles</span> :
      time < line.start ? <button className="upcoming" onClick={() => seek(line.start)}>
        <span className="mono">{clock(Math.max(0, line.start + offset))}</span><span>{line.text}</span>
      </button> :
      <p>{(line.words?.length ? line.words : [line]).map((word, i) =>
        <Fragment key={i}>{i > 0 && ' '}<button
          aria-current={time >= word.start && time < word.end ? 'true' : undefined}
          onClick={() => seek(word.start)}>{word.text}</button></Fragment>)}</p>}
  </div>
}
