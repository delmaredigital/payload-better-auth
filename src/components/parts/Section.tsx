import { useId, type ReactNode } from 'react'
import { color, font, space } from '../theme.js'

/** One subject on the user's page: its name and state on the left, the button for it on the right. */
export function Section({ title, state, action, className, children }: {
  title: string
  /** Always takes its line, also while it is not known yet. */
  state: ReactNode
  action?: ReactNode
  className: string
  children?: ReactNode
}) {
  const id = useId()
  return (
    <section className={`field-type ${className}`} aria-labelledby={id} style={{ margin: `${space(1.5)} 0`, fontSize: font.small }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: space(), marginBottom: space(0.5) }}>
        <div>
          <h3 id={id} style={{ margin: 0, fontSize: font.h4, lineHeight: 1.4, fontWeight: 600, color: color.text }}>{title}</h3>
          <div style={{ minHeight: '1.5em', color: color.textMuted[600] }}>{state}</div>
        </div>
        <div style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{action}</div>
      </div>
      {children}
    </section>
  )
}
