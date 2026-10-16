# NIP-49

Private key encryption with a password: `ncryptsec1...` strings. The password (NFKC-normalized) and a random salt go through scrypt, the resulting key seals the secret key with XChaCha20-Poly1305, and a key security byte travels along as associated data.

## Import

```ts
import { nip49 } from 'nostr-core'
```

## nip49.encrypt

```ts
function encrypt(
  secretKey: Uint8Array,
  password: string,
  logN?: number,
  keySecurityByte?: KeySecurityByte
): string
```

Encrypts a 32-byte secret key into an `ncryptsec1...` string.

| Parameter | Type | Description |
|-----------|------|-------------|
| `secretKey` | `Uint8Array` | Secret key (32 raw bytes, not hex or nsec) |
| `password` | `string` | Password; NFKC-normalized before use, so it can be typed identically on other devices |
| `logN` | `number?` | scrypt rounds as a power of 2, from 1 to 20 (default `16`) |
| `keySecurityByte` | `KeySecurityByte?` | `0x00` the key is known to have been handled insecurely, `0x01` it is not known to have been, `0x02` the client does not track this (default) |

**Returns:** `string` - bech32-encoded `ncryptsec` (91 bytes of payload).

Each log_n step doubles memory and time: 16 needs 64 MiB and about 100 ms on a fast computer, 18 needs 256 MiB, 20 needs 1 GiB. The output is non-deterministic: salt and nonce are random.

```ts
const ncryptsec = nip49.encrypt(secretKey, 'correct horse battery staple')
// ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57ls...

const paranoid = nip49.encrypt(secretKey, password, 18, 0x01)
```

**Throws:** `Nip49Error` with code `NIP49_INVALID_KEY` when the key is not 32 bytes, `NIP49_UNSUPPORTED` for a log_n outside 1 to 20 or an unknown key security byte.

## nip49.decrypt

```ts
function decrypt(ncryptsec: string, password: string): Uint8Array
```

Decrypts an `ncryptsec1...` string back into the 32-byte secret key.

| Parameter | Type | Description |
|-----------|------|-------------|
| `ncryptsec` | `string` | bech32 `ncryptsec1...` string |
| `password` | `string` | Password; NFKC-normalized before use |

**Returns:** `Uint8Array` - the secret key (32 bytes).

```ts
const secretKey = nip49.decrypt(ncryptsec, password)
const pubkey = getPublicKey(secretKey)
```

**Throws:** `Nip49Error` with one of these codes:

| Code | When |
|------|------|
| `NIP49_MALFORMED` | Not bech32, wrong prefix, wrong length, or a flipped character (bech32 checksum) |
| `NIP49_UNSUPPORTED` | A version other than 2, a log_n above 20, or an unknown key security byte |
| `NIP49_WRONG_PASSWORD` | The Poly1305 tag does not verify: wrong password or damaged ciphertext |

## nip49.encryptAsync / nip49.decryptAsync

```ts
function encryptAsync(
  secretKey: Uint8Array,
  password: string,
  logN?: number,
  keySecurityByte?: KeySecurityByte
): Promise<string>

function decryptAsync(ncryptsec: string, password: string): Promise<Uint8Array>
```

The same results through scrypt's asynchronous variant, which yields to the event loop every few milliseconds instead of blocking throughout. Timers and I/O get a turn, but a browser page still cannot paint or take input until the work is done; for a responsive UI run either variant in a Web Worker.

```ts
const ncryptsec = await nip49.encryptAsync(secretKey, password)
const secretKey = await nip49.decryptAsync(ncryptsec, password)
```

## nip49.inspect

```ts
function inspect(ncryptsec: string): NcryptsecInfo
```

Reads the parameters without the password, e.g. to warn before a slow decryption or to show how the key was handled before it was encrypted.

```ts
const { logN, keySecurityByte } = nip49.inspect(ncryptsec)
if (logN >= 18) showSpinner()
```

**Returns:** `{ logN: number; keySecurityByte: KeySecurityByte }`

**Throws:** the same `NIP49_MALFORMED` and `NIP49_UNSUPPORTED` errors as `decrypt`.

## Types

```ts
type KeySecurityByte = 0x00 | 0x01 | 0x02

type NcryptsecInfo = {
  logN: number
  keySecurityByte: KeySecurityByte
}
```

## Constants

| Constant | Value | Description |
|----------|-------|-------------|
| `nip49.DEFAULT_LOG_N` | `16` | The default log_n (64 MiB, about 100 ms on a fast computer) |
| `nip49.MAX_LOG_N` | `20` | The largest accepted log_n (1 GiB); above it scrypt needs more memory than JavaScript runtimes give it |

Both are also exported flat as `NIP49_DEFAULT_LOG_N` and `NIP49_MAX_LOG_N`.

## Errors

| Class | Code | Description |
|-------|------|-------------|
| `Nip49Error` | `NIP49_MALFORMED` | The string is not an ncryptsec |
| `Nip49Error` | `NIP49_UNSUPPORTED` | Unknown version, log_n out of range, unknown key security byte |
| `Nip49Error` | `NIP49_WRONG_PASSWORD` | Wrong password or damaged ciphertext |
| `Nip49Error` | `NIP49_INVALID_KEY` | The secret key to encrypt is not 32 bytes |

```ts
import { Nip49Error } from 'nostr-core'

try {
  secretKey = nip49.decrypt(ncryptsec, password)
} catch (err) {
  if (err instanceof Nip49Error && err.code === 'NIP49_WRONG_PASSWORD') showWrongPassword()
  else throw err
}
```

## Test Vector

From the NIP: with password `nostr` and log_n 16,

```
ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57lspw8gsq6yphnm8623nsl8xn9j4jdzz84zm3frztj3z7s35vpzmqf6ksu8r89qk5z2zxfmu5gv8th8wclt0h4p
```

decrypts to `3501454135014541350145413501453fefb02227e449e57cf4d3a3ce05378683`.

## How It Works

1. NFKC-normalizes the password and encodes it as UTF-8
2. Derives a 32-byte key: `scrypt(password, salt = 16 random bytes, N = 2^log_n, r = 8, p = 1)`
3. Encrypts the secret key with XChaCha20-Poly1305, a random 24-byte nonce and the key security byte as associated data
4. Concatenates `version (0x02) || log_n || salt || nonce || key security byte || ciphertext` - 91 bytes
5. bech32-encodes the result with the prefix `ncryptsec`

Decryption runs the steps in reverse; the derived key is zeroed after use. The NIP advises against publishing ncryptsec strings to relays: amassing many of them makes cracking easier.
