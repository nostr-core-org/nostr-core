import { base64 } from '@scure/base'

import { getEventHash, verifyEventSignature, verifiedSymbol } from './event.js'
import type { EventTemplate, NostrEvent, UnsignedEvent, VerifiedEvent } from './event.js'
import { decode as decodeNip19 } from './nip19.js'

// Error classes

export class Nip55Error extends Error {
  code: string
  constructor(message: string, code = 'NIP55_ERROR') {
    super(message)
    this.name = 'Nip55Error'
    this.code = code
  }
}

// Types

export type Nip55Method =
  | 'get_public_key'
  | 'sign_event'
  | 'nip04_encrypt'
  | 'nip04_decrypt'
  | 'nip44_encrypt'
  | 'nip44_decrypt'
  | 'decrypt_zap_event'

/** A method the user can pre-approve with `get_public_key`; `kind` narrows `sign_event`. */
export type Nip55Permission = {
  type: string
  kind?: number
}

export type Nip55Request =
  | { type: 'get_public_key'; permissions?: Nip55Permission[] }
  /** The event to sign. Include `pubkey` so a signer with several accounts picks the right one. */
  | { type: 'sign_event'; event: EventTemplate | UnsignedEvent; currentUser?: string }
  | { type: 'nip04_encrypt' | 'nip44_encrypt'; plaintext: string; pubkey: string; currentUser?: string }
  | { type: 'nip04_decrypt' | 'nip44_decrypt'; ciphertext: string; pubkey: string; currentUser?: string }
  | { type: 'decrypt_zap_event'; event: NostrEvent; currentUser?: string }

/** `sign_event` answers with the bare signature or the whole signed event. */
export type Nip55ReturnType = 'signature' | 'event'

/** With `gzip` a returned event is `"Signer1" + base64(gzip(json))`, for long events. */
export type Nip55CompressionType = 'none' | 'gzip'

export type Nip55UrlOptions = {
  /**
   * Where the signer sends the result: it opens this URL with the result
   * appended, percent-encoded. Without it the signer copies the result to
   * the clipboard. See {@link parseSignerCallback} for what works.
   */
  callbackUrl?: string
  /** `sign_event` only. Default `signature`. */
  returnType?: Nip55ReturnType
  /** `sign_event` with `returnType: 'event'` only. Default `none`. */
  compressionType?: Nip55CompressionType
}

// Constants

const SCHEME = 'nostrsigner:'
const COMPRESSED_PREFIX = 'Signer1'
const HEX_KEY = /^[0-9a-f]{64}$/
const HEX_SIGNATURE = /^[0-9a-f]{128}$/

// Helpers

function checkHexKey(value: string, name: string): string {
  if (!HEX_KEY.test(value)) throw new Nip55Error(`${name} must be a 64-char hex public key`, 'NIP55_INVALID_REQUEST')
  return value
}

function requireResult(result: string): string {
  const value = result.trim()
  if (!value) throw new Nip55Error('the signer returned an empty result (request rejected?)', 'NIP55_REJECTED')
  return value
}

function isSignedEvent(value: unknown): value is NostrEvent {
  if (typeof value !== 'object' || value === null) return false
  const event = value as Record<string, unknown>
  return typeof event.id === 'string' && typeof event.sig === 'string' && typeof event.pubkey === 'string'
}

function sameEvent(a: NostrEvent, b: UnsignedEvent): boolean {
  return (
    a.pubkey === b.pubkey &&
    a.kind === b.kind &&
    a.content === b.content &&
    a.created_at === b.created_at &&
    JSON.stringify(a.tags) === JSON.stringify(b.tags)
  )
}

function gunzip(bytes: Uint8Array): Promise<string> {
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes))
      controller.close()
    },
  })
  return new Response(source.pipeThrough(new DecompressionStream('gzip'))).text()
}

// Public API

/**
 * Build the `nostrsigner:` URL that asks an Android signer app (Amber and
 * others) for something. Open it as a link the user taps; browsers block
 * scripted navigation to app schemes without a user gesture.
 *
 * The payload (event JSON, plaintext or ciphertext) is the URL's path and the
 * parameters its query, each percent-encoded: `nostrsigner:<payload>?type=…`.
 *
 * Amber 6.6.9 and its 7.0 pre-releases decode the whole link before they cut
 * the payload at its first `?`, so a payload that contains `?` does not reach
 * them whole. From a link they also ignore `permissions` and `current_user`
 * and do not answer `decrypt_zap_event`.
 */
export function buildSignerUrl(request: Nip55Request, options: Nip55UrlOptions = {}): string {
  const params: [string, string][] = [['type', request.type]]
  let payload = ''

  switch (request.type) {
    case 'get_public_key':
      if (request.permissions?.length) params.push(['permissions', JSON.stringify(request.permissions)])
      break
    case 'sign_event':
    case 'decrypt_zap_event':
      payload = JSON.stringify(request.event)
      break
    case 'nip04_encrypt':
    case 'nip44_encrypt':
      payload = request.plaintext
      params.push(['pubkey', checkHexKey(request.pubkey, 'pubkey')])
      break
    case 'nip04_decrypt':
    case 'nip44_decrypt':
      payload = request.ciphertext
      params.push(['pubkey', checkHexKey(request.pubkey, 'pubkey')])
      break
    default:
      throw new Nip55Error(`unknown method ${(request as { type: string }).type}`, 'NIP55_INVALID_REQUEST')
  }

  if (request.type !== 'get_public_key' && request.currentUser) {
    params.push(['current_user', checkHexKey(request.currentUser, 'currentUser')])
  }
  if (request.type === 'sign_event') {
    params.push(['returnType', options.returnType ?? 'signature'])
    params.push(['compressionType', options.compressionType ?? 'none'])
  }
  if (options.callbackUrl) params.push(['callbackUrl', options.callbackUrl])

  const query = params.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')
  return `${SCHEME}${encodeURIComponent(payload)}?${query}`
}

/**
 * The result a signer appended to `callbackUrl`, percent-decoded, or `null`
 * when `url` (typically `location.href`) is not that callback. An empty string
 * means the signer appended nothing.
 *
 * Signers append the result to the callback URL as is, so end the URL with
 * whatever should precede the result, e.g. `https://app.example/#result=`.
 * Amber 6.6.9 splits the signer URL's query at `?` and `&` after decoding it, so a
 * callback URL that contains either loses everything from that character on;
 * put per-request data in the fragment instead, e.g. `#nip55-<id>=`.
 */
export function parseSignerCallback(url: string, callbackUrl: string): string | null {
  if (!url.startsWith(callbackUrl)) return null
  try {
    return decodeURIComponent(url.slice(callbackUrl.length))
  } catch {
    throw new Nip55Error('result is not valid percent-encoding', 'NIP55_INVALID_RESULT')
  }
}

/**
 * Undo `compressionType: 'gzip'`: a result that starts with `Signer1` is
 * `"Signer1" + base64(gzip(json))` and comes back as the JSON; any other
 * result passes through unchanged.
 */
export async function decodeSignerResult(result: string): Promise<string> {
  if (!result.startsWith(COMPRESSED_PREFIX)) return result
  // Standard or URL-safe alphabet, padded or not.
  const encoded = result.slice(COMPRESSED_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/')
  const padded = encoded + '='.repeat((4 - (encoded.length % 4)) % 4)
  try {
    return await gunzip(base64.decode(padded))
  } catch {
    throw new Nip55Error('result is not gzipped base64', 'NIP55_INVALID_RESULT')
  }
}

/** The user's public key (hex) from a `get_public_key` result, which is hex or an npub. */
export function parsePublicKeyResult(result: string): string {
  const value = requireResult(result)
  if (HEX_KEY.test(value)) return value
  try {
    const decoded = decodeNip19(value)
    if (decoded.type === 'npub') return decoded.data
  } catch {
    // not bech32 either
  }
  throw new Nip55Error('result is not a public key', 'NIP55_INVALID_RESULT')
}

/**
 * The signed event from a `sign_event` result: the bare signature
 * (`returnType: 'signature'`) or the signed event JSON (`returnType: 'event'`,
 * decompressed first with {@link decodeSignerResult} when gzipped). `event` is
 * the event that was sent, with the pubkey it was signed for. The result must
 * be for that event and its signature must verify.
 */
export function parseSignEventResult(result: string, event: UnsignedEvent): VerifiedEvent {
  const value = requireResult(result)
  const { kind, tags, content, created_at, pubkey } = event
  let id: string
  let sig: string

  if (HEX_SIGNATURE.test(value)) {
    id = getEventHash(event)
    sig = value
  } else {
    let parsed: unknown
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Nip55Error('result is neither a signature nor an event', 'NIP55_INVALID_RESULT')
    }
    if (!isSignedEvent(parsed)) throw new Nip55Error('result is not a signed event', 'NIP55_INVALID_RESULT')
    if (!sameEvent(parsed, event)) throw new Nip55Error('the signer signed a different event', 'NIP55_MISMATCH')
    id = parsed.id
    sig = parsed.sig
  }

  const signed: NostrEvent = { kind, tags, content, created_at, pubkey, id, sig }
  if (!verifyEventSignature(signed)) throw new Nip55Error('the signature does not verify', 'NIP55_MISMATCH')
  return Object.assign(signed, { [verifiedSymbol]: true as const })
}
