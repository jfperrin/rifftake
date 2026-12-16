import { techniques } from './music'
import type { Mark } from './notation'

function Strokes({ kind, left, right, down, amount, release }: Mark) {
  const middle = (left + right) / 2
  if (kind === 'bend') {
    const y = left <= 7 ? -8 : -2
    const peak = release ? middle : right
    return <>
      <path d={`M${left} ${y} Q${peak} ${y} ${peak} -15`} />
      <path stroke="none" fill="currentColor" d={`M${peak} -21 l-3.8 8 3.8 -1.5 3.8 1.5 Z`} />
      {release && <>
        <path d={`M${peak + 3} -18 Q${right} -18 ${right} -6`} />
        <path stroke="none" fill="currentColor" d={`M${right} 0 l-3.6 -8 3.6 1.5 3.6 -1.5 Z`} />
      </>}
      {amount && <text x={peak} y={-24}>{amount}</text>}
    </>
  }
  if (kind === 'slide') {
    const rise = down ? -5.5 : 5.5
    return <path d={`M${left} ${rise} L${right} ${-rise}`} />
  }
  return <>
    <path d={`M${left} -7 Q${middle} -18 ${right} -7`} />
    <text x={middle} y={-15}>{kind === 'hammer' ? 'H' : 'P'}</text>
  </>
}

export function Gesture({ mark, x, string }: { mark: Mark; x: number; string: number }) {
  return <svg className="gesture" aria-hidden="true" data-gesture={mark.kind} data-release={mark.release || undefined}
    style={{ left: x * 100 + '%', top: 'calc(var(--step) * ' + string + ')' }}>
    <Strokes {...mark} />
  </svg>
}

export function GestureLegend() {
  const kinds = ['bend', 'hammer', 'pull', 'slide'] as const
  return <div className="legend" aria-label="Techniques de jeu">
    {kinds.map(kind => <span key={kind}>
      <svg className="symbol" aria-hidden="true" viewBox={kind === 'slide' ? '0 -13 26 26' : '0 -26 26 26'}>
        <Strokes kind={kind} left={kind === 'bend' ? 8 : 3} right={kind === 'bend' ? 21 : 23} />
      </svg>{techniques[kind]}
    </span>)}
  </div>
}
