import { color, radius, space } from '../theme.js'

const bar = (width: string) => (
  <div style={{ width, height: '12px', borderRadius: radius.small, background: color.surfaceRaised[150] }} />
)

/** Two gray rows in the shape of the list that is loading, so that nothing jumps when it is there. */
export function ListPlaceholder({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} style={{ border: `1px solid ${color.border[100]}`, borderRadius: radius.medium }}>
      {[0, 1].map((row) => (
        <div
          key={row}
          style={{ display: 'grid', gap: space(0.5), padding: space(), borderTop: row > 0 ? `1px solid ${color.border[100]}` : 'none' }}
        >
          {bar('30%')}
          {bar('60%')}
        </div>
      ))}
    </div>
  )
}
