import * as payloadUI from '@payloadcms/ui'

/**
 * True in Payload 4's admin panel. Its UI package brings its own router context,
 * which Payload 3's does not have.
 *
 * `in`, and not a named import or `payloadUI.RouterAdapterContext`: those make a
 * bundler report the missing export on Payload 3.
 */
export const isPayload4 = 'RouterAdapterContext' in payloadUI
