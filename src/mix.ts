export const stems = ['guitar', 'vocals', 'bass', 'drums', 'piano', 'other'] as const
export type Stem = typeof stems[number]
export type Waveforms = Record<Stem, number[]>
export type Channel = { level: number; muted: boolean; solo: boolean }
export type Mix = Record<Stem, Channel>
export type Change = { id: Stem; action: 'mute' | 'solo' } | { id: Stem; action: 'level'; level: number } | { action: 'reset' }

export function defaultMix(): Mix {
  return Object.fromEntries(stems.map(id => [id, { level: 100, muted: false, solo: false }])) as Mix
}

export function updateMix(mix: Mix, change: Change): Mix {
  if (change.action === 'reset') return defaultMix()
  const channel = { ...mix[change.id] }
  switch (change.action) {
    case 'mute':
      channel.muted = !channel.muted
      if (channel.muted) channel.solo = false
      break
    case 'solo':
      channel.solo = !channel.solo
      if (channel.solo) channel.muted = false
      break
    case 'level':
      channel.level = Math.max(0, Math.min(100, change.level))
      channel.muted = false
      break
  }
  return { ...mix, [change.id]: channel }
}

export function gain(mix: Mix, id: Stem) {
  const { level, muted, solo } = mix[id]
  if (muted || (!solo && stems.some(key => mix[key].solo))) return 0
  return level / 100
}

export function modified(mix: Mix) {
  return stems.some(id => mix[id].solo || mix[id].muted || mix[id].level !== 100)
}

// Each pair of samples forms one vertical bar in a 512 × 40 viewBox.
export function waveformPath(peaks: number[]): string {
  let path = ''
  for (let i = 0; i < peaks.length; i += 2) {
    const peak = Math.min(1, Math.max(peaks[i], peaks[i + 1] ?? 0))
    if (!(peak > 0)) continue
    const radius = Math.max(1, Math.round(peak * 19))
    const x = Math.round(512 * (i + 1) / peaks.length)
    path += `M${x} ${20 - radius}V${20 + radius}`
  }
  return path
}
