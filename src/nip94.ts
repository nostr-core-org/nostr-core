import { finalizeEvent, type NostrEvent, type EventTemplate } from './event.js'

/**
 * NIP-94 - File Metadata (kind 1063), plus an addressable variant.
 * https://github.com/nostr-protocol/nips/blob/master/94.md
 *
 * A kind 1063 event describes one file: where to fetch it, its MIME type, its
 * hash, and how to preview it. The addressable variant
 * ({@link ADDRESSABLE_FILE_METADATA_KIND}) carries the same tags plus a `d`
 * tag, so a record can be replaced to point at new content while links to it
 * (`naddr`) keep working.
 */

// ── Event Kinds ────────────────────────────────────────────────────────

/** NIP-94 file metadata. */
export const FILE_METADATA_KIND = 1063

/**
 * Addressable file metadata: the NIP-94 tags plus a `d` tag.
 *
 * Provisional. nostr-protocol/nips#1532 proposes a `d` tag for file metadata
 * but names no kind; 31063 is the number in use (Lotus Drive publishes its
 * public links with it). Pass `kind` to use a different one.
 */
export const ADDRESSABLE_FILE_METADATA_KIND = 31063

// ── Types ──────────────────────────────────────────────────────────────

/** A `thumb` or `image` tag: a URL and, optionally, the SHA-256 of what it serves. */
export type FileReference = {
  url: string
  /** SHA-256 of the file at `url`, lowercase hex. */
  hash?: string
}

/** The NIP-94 fields of one file. Tag names are given in brackets. */
export type FileMetadata = {
  /** [`url`] Where to download the file. `https:` or `http:`. */
  url: string
  /** [`m`] MIME type, lowercase, e.g. `image/jpeg`. */
  mimeType?: string
  /** [`x`] SHA-256 of the file, lowercase hex. */
  hash?: string
  /** [`ox`] SHA-256 of the original file, before the server transformed it. */
  originalHash?: string
  /** [`size`] Size in bytes. */
  size?: number
  /** [`dim`] Pixel size, `<width>x<height>`, e.g. `1920x1080`. */
  dim?: string
  /** [`magnet`] Magnet URI. */
  magnet?: string
  /** [`i`] Torrent infohash. */
  infohash?: string
  /** [`blurhash`] Placeholder shown while the file loads. */
  blurhash?: string
  /** [`thumb`] Thumbnail with the same aspect ratio. */
  thumb?: FileReference
  /** [`image`] Preview image with the same dimensions. */
  image?: FileReference
  /** [`summary`] Text excerpt. */
  summary?: string
  /** [`alt`] Accessibility description. */
  alt?: string
  /** [`fallback`] Other URLs serving the same file, tried when `url` fails. */
  fallback?: string[]
  /** [`service`] The service serving the file, e.g. `nip96`. */
  service?: string
  /** Event content: a description or caption. */
  description?: string
  /** [`d`] Identifier of an addressable record. */
  identifier?: string
  /** Tags this module does not know, kept as they are. */
  extraTags?: string[][]
}

export type ParsedFileMetadata = FileMetadata & {
  kind: number
  /** `<kind>:<pubkey>:<d>`, for an addressable kind. */
  address?: string
}

// ── Checks ─────────────────────────────────────────────────────────────

const HASH = /^[0-9a-f]{64}$/i
const DIM = /^([1-9]\d*)x([1-9]\d*)$/

function isHttpUrl(value: string | undefined): value is string {
  if (!value) return false
  try {
    const { protocol } = new URL(value)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

function isSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isAddressableKind(kind: number): boolean {
  return kind >= 30000 && kind < 40000
}

function requireUrl(value: string, field: string): void {
  if (!isHttpUrl(value)) throw new Error(`nip94: ${field} must be an https: or http: URL`)
}

function requireHash(value: string, field: string): string {
  if (!HASH.test(value)) throw new Error(`nip94: ${field} must be a SHA-256 hex string`)
  return value.toLowerCase()
}

// ── Build ──────────────────────────────────────────────────────────────

function referenceTag(name: string, ref: FileReference): string[] {
  requireUrl(ref.url, name)
  return ref.hash ? [name, ref.url, requireHash(ref.hash, `${name} hash`)] : [name, ref.url]
}

/**
 * The NIP-94 tags for a file, with a leading `d` tag when `identifier` is set.
 * `extraTags` are not included; the event template adds them.
 *
 * Throws when a field could not be read back by {@link parseFileMetadata}: a
 * URL that is not `https:` / `http:`, a size that is not a non-negative
 * integer, a `dim` that is not `<width>x<height>`, or a malformed hash.
 */
export function buildFileMetadataTags(file: FileMetadata): string[][] {
  const tags: string[][] = []

  if (file.identifier !== undefined) tags.push(['d', file.identifier])
  requireUrl(file.url, 'url')
  tags.push(['url', file.url])
  if (file.mimeType) tags.push(['m', file.mimeType.toLowerCase()])
  if (file.hash) tags.push(['x', requireHash(file.hash, 'hash')])
  if (file.originalHash) tags.push(['ox', requireHash(file.originalHash, 'originalHash')])
  if (file.size !== undefined) {
    if (!isSize(file.size)) throw new Error('nip94: size must be a non-negative integer')
    tags.push(['size', String(file.size)])
  }
  if (file.dim !== undefined) {
    if (!DIM.test(file.dim)) throw new Error('nip94: dim must be <width>x<height>')
    tags.push(['dim', file.dim])
  }
  if (file.magnet) tags.push(['magnet', file.magnet])
  if (file.infohash) tags.push(['i', file.infohash])
  if (file.blurhash) tags.push(['blurhash', file.blurhash])
  if (file.thumb) tags.push(referenceTag('thumb', file.thumb))
  if (file.image) tags.push(referenceTag('image', file.image))
  if (file.summary) tags.push(['summary', file.summary])
  if (file.alt) tags.push(['alt', file.alt])
  for (const url of file.fallback ?? []) {
    requireUrl(url, 'fallback')
    tags.push(['fallback', url])
  }
  if (file.service) tags.push(['service', file.service])

  return tags
}

/**
 * Create an unsigned file metadata event.
 *
 * The kind is `opts.kind` when given; otherwise kind 1063, or
 * {@link ADDRESSABLE_FILE_METADATA_KIND} when `identifier` is set. An
 * addressable kind without an `identifier` throws.
 */
export function createFileMetadataEventTemplate(file: FileMetadata, opts?: { kind?: number }): EventTemplate {
  const kind = opts?.kind ?? (file.identifier !== undefined ? ADDRESSABLE_FILE_METADATA_KIND : FILE_METADATA_KIND)
  if (isAddressableKind(kind) && file.identifier === undefined) {
    throw new Error(`nip94: kind ${kind} is addressable and needs an identifier (d tag)`)
  }

  const tags = buildFileMetadataTags(file)
  if (file.extraTags) tags.push(...file.extraTags)

  return {
    kind,
    tags,
    content: file.description ?? '',
    created_at: Math.floor(Date.now() / 1000),
  }
}

/** Create and sign a file metadata event. See {@link createFileMetadataEventTemplate}. */
export function createFileMetadataEvent(
  file: FileMetadata,
  secretKey: Uint8Array,
  opts?: { kind?: number },
): NostrEvent {
  return finalizeEvent(createFileMetadataEventTemplate(file, opts), secretKey)
}

// ── Parse ──────────────────────────────────────────────────────────────

const KNOWN_TAGS = new Set([
  'd', 'url', 'm', 'x', 'ox', 'size', 'dim', 'magnet', 'i',
  'blurhash', 'thumb', 'image', 'summary', 'alt', 'fallback', 'service',
])

function readReference(tag: string[]): FileReference | undefined {
  if (!isHttpUrl(tag[1])) return undefined
  const hash = tag[2]
  return hash && HASH.test(hash) ? { url: tag[1], hash: hash.toLowerCase() } : { url: tag[1] }
}

/**
 * Read a file metadata event.
 *
 * Returns null when the event is not one: its kind is not accepted (by
 * default 1063 and {@link ADDRESSABLE_FILE_METADATA_KIND}; pass `kinds` to
 * change that), or it has no `url` tag with an `https:` / `http:` URL.
 *
 * Fields that fail their check are left out rather than trusted: `fallback`,
 * `thumb` and `image` URLs that are not `https:` / `http:`, a `size` that is
 * not a non-negative integer, a `dim` that is not `<width>x<height>`, and
 * hashes that are not SHA-256 hex. Hashes and the MIME type come back
 * lowercase. Tags this module does not know are returned in `extraTags`.
 */
export function parseFileMetadata(event: NostrEvent, opts?: { kinds?: number[] }): ParsedFileMetadata | null {
  const kinds = opts?.kinds ?? [FILE_METADATA_KIND, ADDRESSABLE_FILE_METADATA_KIND]
  if (!kinds.includes(event.kind)) return null

  const first = (name: string) => event.tags.find(t => t[0] === name)?.[1]

  const url = first('url')
  if (!isHttpUrl(url)) return null

  const result: ParsedFileMetadata = { kind: event.kind, url }

  const identifier = first('d')
  if (identifier !== undefined) result.identifier = identifier
  if (isAddressableKind(event.kind)) {
    result.identifier = identifier ?? ''
    result.address = `${event.kind}:${event.pubkey}:${result.identifier}`
  }

  const mimeType = first('m')
  if (mimeType) result.mimeType = mimeType.toLowerCase()

  const hash = first('x')
  if (hash && HASH.test(hash)) result.hash = hash.toLowerCase()
  const originalHash = first('ox')
  if (originalHash && HASH.test(originalHash)) result.originalHash = originalHash.toLowerCase()

  const size = first('size')
  if (size !== undefined && /^\d+$/.test(size) && isSize(Number(size))) result.size = Number(size)

  const dim = first('dim')
  if (dim && DIM.test(dim)) result.dim = dim

  const magnet = first('magnet')
  if (magnet) result.magnet = magnet
  const infohash = first('i')
  if (infohash) result.infohash = infohash
  const blurhash = first('blurhash')
  if (blurhash) result.blurhash = blurhash

  const thumbTag = event.tags.find(t => t[0] === 'thumb')
  const thumb = thumbTag && readReference(thumbTag)
  if (thumb) result.thumb = thumb
  const imageTag = event.tags.find(t => t[0] === 'image')
  const image = imageTag && readReference(imageTag)
  if (image) result.image = image

  const summary = first('summary')
  if (summary) result.summary = summary
  const alt = first('alt')
  if (alt) result.alt = alt

  const fallback = event.tags.filter(t => t[0] === 'fallback' && isHttpUrl(t[1])).map(t => t[1])
  if (fallback.length > 0) result.fallback = fallback

  const service = first('service')
  if (service) result.service = service

  if (event.content) result.description = event.content

  const extraTags = event.tags.filter(t => !KNOWN_TAGS.has(t[0]))
  if (extraTags.length > 0) result.extraTags = extraTags

  return result
}

/** `<kind>:<pubkey>:<d>` of an addressable file record. */
export function buildFileMetadataAddress(
  pubkey: string,
  identifier: string,
  kind: number = ADDRESSABLE_FILE_METADATA_KIND,
): string {
  return `${kind}:${pubkey}:${identifier}`
}
