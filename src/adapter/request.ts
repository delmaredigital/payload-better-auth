import type { BasePayload, PayloadRequest } from 'payload'

type CreateRequest = (options: object, payload: BasePayload) => Promise<PayloadRequest>

/**
 * Complete `req` the way the Local API does, and return that same object. The
 * function was renamed in Payload 4: Payload 3 takes `payload` as its second
 * argument, Payload 4 among the options. Payload 3 also has a
 * `createPayloadRequest`, for web requests, so its own name is tried first.
 */
export async function completeRequest(payload: BasePayload, req: object): Promise<PayloadRequest> {
  const exports = await import('payload') as unknown as Record<string, CreateRequest | undefined>
  const create = 'createLocalReq' in exports ? exports.createLocalReq : exports.createPayloadRequest
  if (!create) throw new Error('[payload-adapter] This version of Payload cannot create a request')
  return create({ req, payload }, payload)
}
