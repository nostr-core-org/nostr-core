import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { bech32 } from '@scure/base'

import { nip49, nip19, Nip49Error, generateSecretKey } from '../dist/index.js'

// The NIP-49 test vector: password "nostr", log_n 16.
const VECTOR =
  'ncryptsec1qgg9947rlpvqu76pj5ecreduf9jxhselq2nae2kghhvd5g7dgjtcxfqtd67p9m0w57lspw8gsq6yphnm8623nsl8xn9j4jdzz84zm3frztj3z7s35vpzmqf6ksu8r89qk5z2zxfmu5gv8th8wclt0h4p'
const VECTOR_KEY = '3501454135014541350145413501453fefb02227e449e57cf4d3a3ce05378683'

const secretKey = hexToBytes('7f7ff03d123792d6ac594bfa67bf6d0c0ab55b6b1fdb6249303fe861f1ccba9a')
const hex = (bytes: Uint8Array) => bytesToHex(bytes)

function codeOf(fn: () => unknown): string {
  try {
    fn()
  } catch (err) {
    assert.ok(err instanceof Nip49Error, `expected a Nip49Error, got ${err}`)
    return err.code
  }
  return 'no error'
}

// A 91-byte payload with the given header bytes, bech32-encoded as ncryptsec.
function ncryptsecWith(version: number, logN: number, keySecurityByte: number): string {
  const payload = new Uint8Array(91)
  payload[0] = version
  payload[1] = logN
  payload[42] = keySecurityByte
  return bech32.encode('ncryptsec', bech32.toWords(payload), 200)
}

test('nip49: decrypts the NIP-49 test vector', () => {
  assert.equal(hex(nip49.decrypt(VECTOR, 'nostr')), VECTOR_KEY)
  assert.deepEqual(nip49.inspect(VECTOR), { logN: 16, keySecurityByte: 0 })
})

test('nip49: round trip keeps the key, log_n and key security byte', () => {
  for (const keySecurityByte of [0, 1, 2] as const) {
    const ncryptsec = nip49.encrypt(secretKey, 'correct horse', 4, keySecurityByte)
    assert.match(ncryptsec, /^ncryptsec1[02-9ac-hj-np-z]+$/)
    assert.equal(hex(nip49.decrypt(ncryptsec, 'correct horse')), hex(secretKey))
    assert.deepEqual(nip49.inspect(ncryptsec), { logN: 4, keySecurityByte })
  }
  // Fresh salt and nonce every time.
  assert.notEqual(nip49.encrypt(secretKey, 'pw', 4), nip49.encrypt(secretKey, 'pw', 4))
  // Defaults: log_n 16, key security 0x02.
  const defaults = nip49.encrypt(secretKey, 'pw')
  assert.deepEqual(nip49.inspect(defaults), { logN: 16, keySecurityByte: 2 })
  assert.equal(hex(nip49.decrypt(defaults, 'pw')), hex(secretKey))
  // A generated key survives too.
  const generated = generateSecretKey()
  assert.equal(hex(nip49.decrypt(nip49.encrypt(generated, 'pw', 4), 'pw')), hex(generated))
})

test('nip49: passwords are NFKC-normalized (the NIP example)', () => {
  // U+212B U+2126 U+1E9B U+0323 normalizes to U+00C5 U+03A9 U+1E69.
  const typed = 'ÅΩẛ̣'
  const normalized = 'ÅΩṩ'
  assert.equal(hex(nip49.decrypt(nip49.encrypt(secretKey, typed, 4), normalized)), hex(secretKey))
  // An umlaut typed as a combining diaeresis is the same password as the precomposed one.
  assert.equal(hex(nip49.decrypt(nip49.encrypt(secretKey, 'Grüße', 4), 'Grüße')), hex(secretKey))
  // Different passwords stay different.
  assert.equal(codeOf(() => nip49.decrypt(nip49.encrypt(secretKey, 'pw', 4), 'PW')), 'NIP49_WRONG_PASSWORD')
})

test('nip49: wrong password and damaged data', () => {
  const ncryptsec = nip49.encrypt(secretKey, 'right', 4)
  assert.equal(codeOf(() => nip49.decrypt(ncryptsec, 'wrong')), 'NIP49_WRONG_PASSWORD')
  assert.equal(codeOf(() => nip49.decrypt(ncryptsec, '')), 'NIP49_WRONG_PASSWORD')
  // A flipped ciphertext byte behind a valid bech32 checksum: the Poly1305 tag catches it.
  const bytes = bech32.fromWords(bech32.decode(ncryptsec as `${string}1${string}`, 200).words)
  bytes[60] ^= 1
  assert.equal(codeOf(() => nip49.decrypt(bech32.encode('ncryptsec', bech32.toWords(bytes), 200), 'right')), 'NIP49_WRONG_PASSWORD')
  // A flipped character: the bech32 checksum catches it.
  const flipped = ncryptsec.slice(0, 60) + (ncryptsec[60] === 'q' ? 'p' : 'q') + ncryptsec.slice(61)
  assert.equal(codeOf(() => nip49.decrypt(flipped, 'right')), 'NIP49_MALFORMED')
})

test('nip49: malformed and unsupported input', () => {
  assert.equal(codeOf(() => nip49.decrypt('', 'pw')), 'NIP49_MALFORMED')
  assert.equal(codeOf(() => nip49.decrypt('not bech32', 'pw')), 'NIP49_MALFORMED')
  assert.equal(codeOf(() => nip49.decrypt(nip19.npubEncode(hex(secretKey)), 'pw')), 'NIP49_MALFORMED')
  assert.equal(codeOf(() => nip49.decrypt(bech32.encode('ncryptsec', bech32.toWords(new Uint8Array(90)), 200), 'pw')), 'NIP49_MALFORMED')
  assert.equal(codeOf(() => nip49.inspect(ncryptsecWith(1, 16, 2))), 'NIP49_UNSUPPORTED')
  assert.equal(codeOf(() => nip49.inspect(ncryptsecWith(2, 0, 2))), 'NIP49_UNSUPPORTED')
  assert.equal(codeOf(() => nip49.inspect(ncryptsecWith(2, 21, 2))), 'NIP49_UNSUPPORTED')
  assert.equal(codeOf(() => nip49.inspect(ncryptsecWith(2, 16, 3))), 'NIP49_UNSUPPORTED')
  assert.deepEqual(nip49.inspect(ncryptsecWith(2, 20, 0)), { logN: 20, keySecurityByte: 0 })

  assert.equal(codeOf(() => nip49.encrypt(new Uint8Array(31), 'pw', 4)), 'NIP49_INVALID_KEY')
  assert.equal(codeOf(() => nip49.encrypt(hex(secretKey) as never, 'pw', 4)), 'NIP49_INVALID_KEY')
  assert.equal(codeOf(() => nip49.encrypt(secretKey, 'pw', 0)), 'NIP49_UNSUPPORTED')
  assert.equal(codeOf(() => nip49.encrypt(secretKey, 'pw', 21)), 'NIP49_UNSUPPORTED')
  assert.equal(codeOf(() => nip49.encrypt(secretKey, 'pw', 4.5)), 'NIP49_UNSUPPORTED')
  assert.equal(codeOf(() => nip49.encrypt(secretKey, 'pw', 4, 3 as never)), 'NIP49_UNSUPPORTED')
})

test('nip49: the async variants give the same results', async () => {
  const ncryptsec = await nip49.encryptAsync(secretKey, 'async', 6, 1)
  assert.deepEqual(nip49.inspect(ncryptsec), { logN: 6, keySecurityByte: 1 })
  assert.equal(hex(nip49.decrypt(ncryptsec, 'async')), hex(secretKey))
  assert.equal(hex(await nip49.decryptAsync(VECTOR, 'nostr')), VECTOR_KEY)
  await assert.rejects(nip49.decryptAsync(ncryptsec, 'nope'), (err: Nip49Error) => err instanceof Nip49Error && err.code === 'NIP49_WRONG_PASSWORD')
  await assert.rejects(nip49.encryptAsync(secretKey, 'pw', 21), (err: Nip49Error) => err.code === 'NIP49_UNSUPPORTED')
})

test('nip49: constants', () => {
  assert.equal(nip49.DEFAULT_LOG_N, 16)
  assert.equal(nip49.MAX_LOG_N, 20)
})
