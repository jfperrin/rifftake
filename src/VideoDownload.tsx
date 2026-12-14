import { Download, LoaderCircle, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

export function VideoDownload({ id, title }: { id: string; title: string }) {
  const [pending, setPending] = useState(false)
  const [error, fail] = useState('')
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [])

  async function download() {
    if (current.current) { current.current.abort(); return }
    const controller = new AbortController()
    current.current = controller
    setPending(true)
    fail('')
    try {
      const response = await fetch('/api/jobs/' + encodeURIComponent(id) + '/download', {
        method: 'POST', signal: controller.signal,
      })
      if (!response.ok) {
        const message = await response.json().catch(() => null)
        throw new Error(message?.detail || 'Vidéo indisponible.')
      }
      const blob = await response.blob()
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = title.replace(/[^\p{L}\p{N} _.-]/gu, '_').slice(0, 130) + '.mp4'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 30000)
    } catch (e) {
      if (!controller.signal.aborted) fail(e instanceof Error ? e.message : 'Téléchargement impossible.')
    } finally {
      current.current = null
      setPending(false)
    }
  }
  return <>
    <button className="download-video" title={pending ? 'Annuler le téléchargement' : 'Télécharger la vidéo en MP4'}
      onClick={download}>{pending ? <><LoaderCircle className="spin" />Préparation… <X /></> : <><Download />MP4</>}
    </button>
    {error && <span className="download-error" role="alert">{error}</span>}
  </>
}
