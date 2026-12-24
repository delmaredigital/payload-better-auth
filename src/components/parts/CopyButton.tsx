'use client'

import { useState, type CSSProperties } from 'react'

export function CopyButton({ text, label = 'Copy', style }: { text: string; label?: string; style?: CSSProperties }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('copied')
      setTimeout(() => setStatus('idle'), 2000)
    } catch {
      // Clipboard permission denied — tell the user instead of failing silently.
      setStatus('failed')
    }
  }

  return (
    <button type="button" onClick={() => void copy()} style={style}>
      {status === 'copied' ? 'Copied!' : status === 'failed' ? 'Copy failed. Select it yourself.' : label}
    </button>
  )
}
