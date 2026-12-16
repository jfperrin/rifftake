import type { Score } from './music'

export type Stage = 'uploading' | 'queued' | 'extracting' | 'transcribing' | 'separating' | 'reading' | 'locating'
export type SeparationProgress = { processed: number; total: number; encoded?: number }
type Job = { status: Stage | 'error' | 'done'; result?: Score; error?: string; progress?: SeparationProgress }
type Report = (stage: Stage, detail?: SeparationProgress) => void
type TimedText = { start: number; end: number; text: string }
export type LyricLine = TimedText & { words?: TimedText[] }
type LyricsJob = {
  status: 'queued' | 'transcribing' | 'error' | 'done'
  result?: { language: string; lines: LyricLine[] }
  error?: string
}

export async function request<T>(url: string, signal: AbortSignal, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, signal }).catch(() => null)
  const data = await response?.json().catch(() => null)
  if (!response?.ok || !data) {
    throw new Error(typeof data?.detail === 'string' ? data.detail :
      'Le serveur de transcription est inaccessible. Vérifiez que le service local est lancé.')
  }
  return data
}

export async function extractLyrics(id: string, signal: AbortSignal) {
  const url = '/api/jobs/' + encodeURIComponent(id) + '/lyrics'
  let job = await request<LyricsJob>(url, signal, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })
  // The stems also feed the mixer. Never delete that job when lyrics are hidden.
  while (job.status === 'queued' || job.status === 'transcribing') {
    await new Promise(resolve => setTimeout(resolve, 750))
    signal.throwIfAborted()
    job = await request<LyricsJob>(url, signal)
  }
  if (job.status !== 'done' || !job.result) throw new Error(job.error || 'Transcription des paroles impossible.')
  return job.result.lines
}

export async function analyze(source: string | File, signal: AbortSignal, progress: Report, mode: 'mix' | 'isolate' | 'visual' = 'mix') {
  const file = typeof source !== 'string'
  const form = new FormData()
  if (file) form.append('file', source)
  progress(file ? 'uploading' : 'queued')
  const { id } = await request<{ id: string }>(file ? '/api/upload' + (mode === 'mix' ? '' : '?' + mode + '=true') : '/api/jobs', signal, {
    method: 'POST',
    headers: file ? {} : { 'Content-Type': 'application/json' },
    body: file ? form : JSON.stringify({ videoId: source, isolate: mode === 'isolate', visual: mode === 'visual' }),
  })
  const url = '/api/jobs/' + encodeURIComponent(id)
  const cancel = () => { void fetch(url, { method: 'DELETE', keepalive: true }).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for (;;) {
      const job = await request<Job>(url, signal)
      if (job.status === 'error') throw new Error(job.error || 'Impossible de transcrire cet extrait.')
      if (job.status === 'done') {
        if (!job.result) throw new Error('Résultat de transcription indisponible.')
        return { ...job.result, id }
      }
      progress(job.status, job.progress)
      await new Promise(resolve => setTimeout(resolve, 750))
    }
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
