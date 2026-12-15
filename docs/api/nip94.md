# NIP-94

File Metadata - a kind 1063 event that describes one file: where to fetch it, its MIME type and hash, and how to preview it. The same helpers read and write an addressable variant, so a file record can move to new content while links to it keep working.

## Import

```ts
import { nip94 } from 'nostr-core'
// or import individual functions
import {
  buildFileMetadataTags,
  createFileMetadataEventTemplate,
  createFileMetadataEvent,
  parseFileMetadata,
  buildFileMetadataAddress,
  FILE_METADATA_KIND,
  ADDRESSABLE_FILE_METADATA_KIND,
} from 'nostr-core'
```

## Event Kinds

| Constant | Value | Description |
|----------|-------|-------------|
| `FILE_METADATA_KIND` | `1063` | NIP-94 file metadata |
| `ADDRESSABLE_FILE_METADATA_KIND` | `31063` | The same tags plus a `d` tag (provisional) |

::: info The addressable variant
[nips#1532](https://github.com/nostr-protocol/nips/pull/1532) proposes a `d` tag for file metadata but names no kind. `31063` is the number in use (Lotus Drive publishes public file links with it, so a link always shows the file's newest version). Pass `kind` to use another one.
:::

## FileMetadata

```ts
type FileMetadata = {
  url: string                 // url       https: or http:
  mimeType?: string           // m         lowercase
  hash?: string               // x         SHA-256, hex
  originalHash?: string       // ox        SHA-256 before the server transformed it
  size?: number               // size      bytes, non-negative integer
  dim?: string                // dim       '<width>x<height>'
  magnet?: string             // magnet
  infohash?: string           // i         torrent infohash
  blurhash?: string           // blurhash
  thumb?: FileReference       // thumb     same aspect ratio
  image?: FileReference       // image     same dimensions
  summary?: string            // summary
  alt?: string                // alt
  fallback?: string[]         // fallback  repeatable
  service?: string            // service   e.g. 'nip96'
  description?: string        // event content
  identifier?: string         // d         addressable records
  extraTags?: string[][]
}

type FileReference = { url: string; hash?: string }   // ["thumb", url, sha256?]

type ParsedFileMetadata = FileMetadata & {
  kind: number
  address?: string            // '<kind>:<pubkey>:<d>' for an addressable kind
}
```

## buildFileMetadataTags

```ts
buildFileMetadataTags(file: FileMetadata): string[][]
```

The NIP-94 tags for a file, with a leading `d` tag when `identifier` is set. Use it to add file metadata to another event; `extraTags` are left to the event template.

**Throws** when a field could not be read back: a URL that is not `https:` / `http:`, a `size` that is not a non-negative integer, a `dim` that is not `<width>x<height>`, or a malformed hash.

## createFileMetadataEventTemplate / createFileMetadataEvent

```ts
createFileMetadataEventTemplate(file: FileMetadata, opts?: { kind?: number }): EventTemplate
createFileMetadataEvent(file: FileMetadata, secretKey: Uint8Array, opts?: { kind?: number }): NostrEvent
```

The kind is `opts.kind` when given; otherwise `1063`, or `31063` when `identifier` is set. An addressable kind without an `identifier` throws.

```ts
const note = nip94.createFileMetadataEvent({
  url: 'https://cdn.example.com/b1674191a88ec5cd.jpg',
  mimeType: 'image/jpeg',
  hash: 'b1674191a88ec5cdd733e4240a81803105dc412d6c6708d53ab94fc248f4f553',
  size: 284_301,
  dim: '1920x1080',
  thumb: { url: 'https://cdn.example.com/thumb.jpg' },
  alt: 'A lighthouse at dusk',
  description: 'Holiday, day 3',
}, sk)

// A file record that can be replaced to point at new content
const link = nip94.createFileMetadataEvent({ identifier: 'report-q3', url, mimeType: 'application/pdf', hash }, sk)
nip94.buildFileMetadataAddress(getPublicKey(sk), 'report-q3') // '31063:<pubkey>:report-q3'
```

## parseFileMetadata

```ts
parseFileMetadata(event: NostrEvent, opts?: { kinds?: number[] }): ParsedFileMetadata | null
```

Returns `null` when the event is not file metadata: its kind is not accepted (by default `1063` and `31063`; pass `kinds` to change that), or it has no `url` tag with an `https:` / `http:` URL.

Fields that fail their check are left out rather than trusted, so an app can render the result as is:

- `fallback`, `thumb` and `image` URLs that are not `https:` / `http:` are dropped (no `javascript:` or `data:` links).
- `size` must be a non-negative integer; `dim` must be `<width>x<height>`.
- Hashes must be SHA-256 hex; hashes and the MIME type come back lowercase.
- Tags the module does not know are returned in `extraTags`.

For an addressable kind, `identifier` is the `d` tag (`''` when missing) and `address` is `<kind>:<pubkey>:<d>`.

## buildFileMetadataAddress

```ts
buildFileMetadataAddress(pubkey: string, identifier: string, kind = ADDRESSABLE_FILE_METADATA_KIND): string
```
