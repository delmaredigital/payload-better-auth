'use client'

import type { CSSProperties } from 'react'
import { color, font, radius, space } from '../theme.js'
import { CopyButton } from './CopyButton.js'

function download(codes: string[]) {
  const blob = new Blob([`${codes.join('\n')}\n`], { type: 'text/plain' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'backup-codes.txt'
  // Firefox only honours a click on an anchor that's in the document, and
  // revoking the URL in the same tick can cancel the download that click
  // just started — so attach, click, then clean up once it's under way.
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

const button: CSSProperties = {
  flex: 1,
  padding: space(0.5),
  background: color.surfaceRaised[150],
  border: 'none',
  borderRadius: radius.small,
  color: color.text,
  fontSize: font.small,
  cursor: 'pointer',
}

/** The backup codes, shown once after two-factor authentication is set up, and two ways to keep them. */
export function BackupCodes({ codes }: { codes: string[] }) {
  return (
    <>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, 1fr)',
          gap: space(0.5),
          background: color.surfaceRaised[100],
          padding: space(),
          borderRadius: radius.small,
          marginBottom: space(0.5),
          fontFamily: 'monospace',
          fontSize: font.small,
          color: color.text,
        }}
      >
        {codes.map((code) => <div key={code}>{code}</div>)}
      </div>
      <div style={{ display: 'flex', gap: space(0.5), marginBottom: space() }}>
        <CopyButton text={codes.join('\n')} label="Copy to Clipboard" style={button} />
        <button type="button" onClick={() => download(codes)} style={button}>
          Download
        </button>
      </div>
    </>
  )
}
