'use client'

import { useRouter } from 'next/navigation.js'
import { LogoutButtonBase } from './LogoutButton.base.js'

/** LogoutButton for Next.js, on both Payload majors. See LogoutButton.base.tsx. */
export function LogoutButton() {
  return <LogoutButtonBase router={useRouter()} />
}

export default LogoutButton
