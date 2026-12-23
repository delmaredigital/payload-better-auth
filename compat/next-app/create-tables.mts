import { getPayload } from 'payload'
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore Payload's own loader resolves the extension.
import config from './src/payload.config.ts'

await getPayload({ config })
process.exit(0)
