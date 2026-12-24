import type { ReactNode } from 'react'

const icon = (paths: ReactNode) => (
  <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ display: 'block' }}>
    {paths}
  </svg>
)

/** Line icons for the sign-in screens, drawn here because the two Payload majors have different sets. */
export const icons = {
  key: icon(<><circle cx="8" cy="15" r="4" /><path d="M11 12l9-9M16 7l3 3M13.5 9.5L16 12" /></>),
  mail: icon(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>),
  code: icon(<><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M8 12h.01M12 12h.01M16 12h.01" /></>),
}
