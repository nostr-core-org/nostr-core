# NIP-55

Android signer application. A client on the same device asks a signer app (Amber and others) to reveal the user's public key, sign an event, or encrypt and decrypt, so the client never handles the private key. nostr-core builds the `nostrsigner:` link and reads the signer's result; opening the link and receiving the callback is the application's job.

For web pages the result comes back as a navigation to a callback URL - a new page load, maybe a new tab - so a request cannot be awaited like a `Signer` call. Store what you asked for before opening the link, and on return read the result from `location.href`. Web apps that need many signatures should consider [NIP-46](./nip46.md): with NIP-55 the user sees the signer for every request.

## Import

```ts
import { nip55 } from 'nostr-core'
// or import individual functions
import {
  buildSignerUrl,
  parseSignerCallback,
  decodeSignerResult,
  parsePublicKeyResult,
  parseSignEventResult,
  Nip55Error,
} from 'nostr-core'
```

## Flow

```ts
const callbackUrl = 'https://app.example/#nip55='

// 1. Build the link and let the user tap it. Browsers block scripted
//    navigation to app schemes without a user gesture.
anchor.href = nip55.buildSignerUrl({ type: 'get_public_key' }, { callbackUrl })

// 2. On the next page load, read the result the signer appended.
const result = nip55.parseSignerCallback(location.href, callbackUrl)
if (result !== null) {
  const pubkey = nip55.parsePublicKeyResult(result)
}
```

## nip55.buildSignerUrl

```ts
function buildSignerUrl(request: Nip55Request, options?: Nip55UrlOptions): string
```

Builds the `nostrsigner:<payload>?type=...` link. The payload (event JSON, plaintext or ciphertext) is the link's path and the parameters its query, each percent-encoded.

| Request `type` | Fields | Payload | Query parameters |
|----------------|--------|---------|------------------|
| `get_public_key` | `permissions?` | - | `permissions` (JSON) |
| `sign_event` | `event`, `currentUser?` | event JSON | `current_user`, `returnType`, `compressionType` |
| `nip04_encrypt`, `nip44_encrypt` | `plaintext`, `pubkey`, `currentUser?` | plaintext | `pubkey`, `current_user` |
| `nip04_decrypt`, `nip44_decrypt` | `ciphertext`, `pubkey`, `currentUser?` | ciphertext | `pubkey`, `current_user` |
| `decrypt_zap_event` | `event`, `currentUser?` | event JSON | `current_user` |

`pubkey` is the other party's public key and `currentUser` the user's own, both 64-char hex. The `event` of `sign_event` may carry a `pubkey`; include it so a signer that holds several accounts picks the right one.

Amber 6.6.9 and its 7.0 pre-releases decode the whole link before they cut the payload at its first `?`, so an event or text that contains `?` does not reach them whole. From a link they also ignore `permissions` and `current_user` and do not answer `decrypt_zap_event`.

| Option | Type | Description |
|--------|------|-------------|
| `callbackUrl` | `string?` | Where the signer sends the result (see below). Without it the signer copies the result to the clipboard |
| `returnType` | `'signature' \| 'event'` | `sign_event` only: the bare signature (default) or the whole signed event |
| `compressionType` | `'none' \| 'gzip'` | `sign_event` with `returnType: 'event'`: `gzip` returns `"Signer1" + base64(gzip(json))`, for long events (default `none`) |

**Returns:** `string` - the `nostrsigner:` URL.

**Throws:** `Nip55Error` with code `NIP55_INVALID_REQUEST` for an unknown method or a public key that is not 64-char hex.

```ts
// Public key, with permissions the user can pre-approve
nip55.buildSignerUrl(
  { type: 'get_public_key', permissions: [{ type: 'sign_event', kind: 1 }, { type: 'nip44_decrypt' }] },
  { callbackUrl },
)
// nostrsigner:?type=get_public_key&permissions=%5B%7B%22type%22...&callbackUrl=https%3A%2F%2Fapp.example%2F%23nip55%3D

// Sign an event
const event = { kind: 1, content: 'Hello', tags: [], created_at: Math.floor(Date.now() / 1000), pubkey }
nip55.buildSignerUrl({ type: 'sign_event', event }, { callbackUrl, returnType: 'event', compressionType: 'gzip' })
// nostrsigner:%7B%22kind%22%3A1...?type=sign_event&returnType=event&compressionType=gzip&callbackUrl=...

// Encrypt for someone
nip55.buildSignerUrl({ type: 'nip44_encrypt', plaintext: 'secret', pubkey: theirPubkey, currentUser: pubkey }, { callbackUrl })
// nostrsigner:secret?type=nip44_encrypt&pubkey=...&current_user=...&callbackUrl=...
```

### The callback URL

The signer opens the callback URL with the result appended as is (percent-encoded), so end the URL with whatever should precede the result, e.g. `https://app.example/#nip55=`. Use a fragment: the result then never reaches a server or its logs. Amber 6.6.9 splits the signer link's query at `?` and `&` after decoding it, so a callback URL that contains either loses everything from that character on. Put per-request data in the fragment path instead, e.g. `https://app.example/#nip55-<id>=`.

## nip55.parseSignerCallback

```ts
function parseSignerCallback(url: string, callbackUrl: string): string | null
```

The result the signer appended to `callbackUrl`, percent-decoded, or `null` when `url` (typically `location.href`) is not that callback. An empty string means the signer appended nothing.

| Parameter | Type | Description |
|-----------|------|-------------|
| `url` | `string` | The page URL after the signer returned |
| `callbackUrl` | `string` | The callback URL the request was built with |

```ts
const result = nip55.parseSignerCallback(location.href, callbackUrl)
if (result === null) return // not a signer answer
```

**Throws:** `Nip55Error` with code `NIP55_INVALID_RESULT` when the appended result is not valid percent-encoding.

## nip55.decodeSignerResult

```ts
function decodeSignerResult(result: string): Promise<string>
```

Undoes `compressionType: 'gzip'`: a result that starts with `Signer1` is `"Signer1" + base64(gzip(json))` and comes back as the JSON; any other result passes through unchanged. Uses the standard `DecompressionStream`.

```ts
const json = await nip55.decodeSignerResult(result)
```

**Throws:** `Nip55Error` with code `NIP55_INVALID_RESULT` when the data is not gzipped base64.

## nip55.parsePublicKeyResult

```ts
function parsePublicKeyResult(result: string): string
```

The user's public key (64-char hex) from a `get_public_key` result, which signers send as hex or as an `npub`.

```ts
const pubkey = nip55.parsePublicKeyResult(result)
```

**Throws:** `Nip55Error` with code `NIP55_REJECTED` for an empty result, `NIP55_INVALID_RESULT` for anything that is not a public key.

## nip55.parseSignEventResult

```ts
function parseSignEventResult(result: string, event: UnsignedEvent): VerifiedEvent
```

The signed event from a `sign_event` result: the bare signature (`returnType: 'signature'`) or the signed event JSON (`returnType: 'event'`; run it through `decodeSignerResult` first when it was gzipped). The result must be for `event` - the same pubkey, kind, content, tags and created_at that were sent - and its signature must verify.

| Parameter | Type | Description |
|-----------|------|-------------|
| `result` | `string` | The signer's result |
| `event` | `UnsignedEvent` | The event that was sent, with the pubkey it was signed for |

**Returns:** `VerifiedEvent` - ready to publish.

```ts
const signed = nip55.parseSignEventResult(await nip55.decodeSignerResult(result), { ...event, pubkey })
await pool.publish(relays, signed)
```

**Throws:** `Nip55Error` with code `NIP55_REJECTED` for an empty result, `NIP55_INVALID_RESULT` when it is neither a signature nor an event, `NIP55_MISMATCH` when the signer signed something else or the signature does not verify.

The results of the other methods need no parsing: `nip04_encrypt` and `nip44_encrypt` return the ciphertext, `nip04_decrypt` and `nip44_decrypt` the plaintext, `decrypt_zap_event` the decrypted event JSON.

## Types

```ts
type Nip55Method =
  | 'get_public_key' | 'sign_event'
  | 'nip04_encrypt' | 'nip04_decrypt' | 'nip44_encrypt' | 'nip44_decrypt'
  | 'decrypt_zap_event'

type Nip55Permission = { type: string; kind?: number }

type Nip55Request =
  | { type: 'get_public_key'; permissions?: Nip55Permission[] }
  | { type: 'sign_event'; event: EventTemplate | UnsignedEvent; currentUser?: string }
  | { type: 'nip04_encrypt' | 'nip44_encrypt'; plaintext: string; pubkey: string; currentUser?: string }
  | { type: 'nip04_decrypt' | 'nip44_decrypt'; ciphertext: string; pubkey: string; currentUser?: string }
  | { type: 'decrypt_zap_event'; event: NostrEvent; currentUser?: string }

type Nip55ReturnType = 'signature' | 'event'
type Nip55CompressionType = 'none' | 'gzip'

type Nip55UrlOptions = {
  callbackUrl?: string
  returnType?: Nip55ReturnType
  compressionType?: Nip55CompressionType
}
```

## Errors

| Class | Code | Description |
|-------|------|-------------|
| `Nip55Error` | `NIP55_INVALID_REQUEST` | Unknown method or malformed public key in the request |
| `Nip55Error` | `NIP55_INVALID_RESULT` | The result is not what the method returns (bad encoding, not gzipped base64, not a key, not an event) |
| `Nip55Error` | `NIP55_REJECTED` | The signer returned an empty result |
| `Nip55Error` | `NIP55_MISMATCH` | The signer signed a different event, or the signature does not verify |

## Native Android apps

Android clients use the same method names, payloads and parameters, but pass the parameters as intent extras (`type`, `pubkey`, `current_user`, `permissions`, `id`) on an `ACTION_VIEW` intent for `nostrsigner:<payload>`, and read `result`, `event`, `package` and `rejected` from the returned intent. `buildSignerUrl` is the web form of that request; see the NIP for the intent and Content Resolver forms.
