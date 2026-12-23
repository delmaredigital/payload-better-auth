'use client'

import { useRouter } from './payload4Navigation.js'
import { LogoutButtonBase } from './LogoutButton.base.js'

/** LogoutButton for Payload 4, in any framework it runs on. See LogoutButton.base.tsx. */
export function LogoutButton() {
  return <LogoutButtonBase router={useRouter()} />
}

export default LogoutButton
