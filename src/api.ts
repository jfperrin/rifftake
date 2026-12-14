import type { Score } from './music'

export type Stage = 'uploading' | 'queued' | 'extracting' | 'transcribing' | 'separating' | 'reading' | 'locating'
type Job = { status: Stage | 'error' | 'done'; result?: Score; error?: string }

async function request<T>(url: string, signal: AbortSignal, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, signal }).catch(() => null)
  const data = await response?.json().catch(() => null)
  if (!response?.ok || !data) {
    throw new Error(typeof data?.detail === 'string' ? data.detail :
      'Le serveur de transcription est inaccessible. Vérifiez que le service local est lancé.')
  }
  return data
}

export async function analyze(source: string | File, signal: AbortSignal, progress: (stage: Stage) => void, mode: 'mix' | 'isolate' | 'visual' = 'mix') {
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
        if (!job.result || (!job.result.notes.length && !job.result.stems)) {
          throw new Error('Aucune note de guitare détectée dans cet extrait.')
        }
        return { ...job.result, id }
      }
      progress(job.status)
      await new Promise(resolve => setTimeout(resolve, 750))
    }
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
