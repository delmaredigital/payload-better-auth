// @ts-ignore -- only Payload 4 exports the hooks; see navigation.ts
import { useRouter as payloadRouter, useSearchParams as payloadSearchParams } from '@payloadcms/ui'
import type { AdminRouter } from './navigation.js'

export const useRouter = payloadRouter as unknown as () => AdminRouter
export const useSearchParams = payloadSearchParams as unknown as () => URLSearchParams
