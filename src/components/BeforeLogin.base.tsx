'use client'

import { useEffect } from 'react'
import { useConfig } from '@payloadcms/ui'
import { adminPath } from './adminPath.js'
import type { RouterProps } from './navigation.js'
import { color } from './theme.js'

export type BeforeLoginProps = {
  /** URL to redirect to for login. Defaults to `${routes.admin}/login`. */
  loginUrl?: string
}

/**
 * BeforeLogin component that redirects to the custom login page.
 * Injected into Payload's beforeLogin slot to intercept default login.
 */
export function BeforeLoginBase({ loginUrl, router }: BeforeLoginProps & RouterProps) {
  const {
    config: {
      routes: { admin: adminRoute },
    },
  } = useConfig()
  const target = loginUrl ?? adminPath(adminRoute, '/login')

  useEffect(() => {
    router.replace(target)
  }, [router, target])

  // Show loading state while redirecting
  return (
    <div
      style={{
        display: 'flex',
        minHeight: '100vh',
        alignItems: 'center',
        justifyContent: 'center',
        background: color.bg,
        color: color.text,
      }}
    >
      <div>Redirecting to login...</div>
    </div>
  )
}
