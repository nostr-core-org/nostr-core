import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { scrypt, scryptAsync } from '@noble/hashes/scrypt.js'
import { concatBytes, randomBytes } from '@noble/hashes/utils.js'
import { bech32 } from '@scure/base'

import { utf8Encoder } from './utils.js'

// Error classes

export class Nip49Error extends Error {
  code: string
  constructor(message: string, code = 'NIP49_ERROR') {
    super(message)
    this.name = 'Nip49Error'
    this.code = code
  }
}

// Types

/**
 * How the key was handled before it was encrypted: `0x00` it is known to have
 * been handled insecurely (stored or pasted unencrypted), `0x01` it is not
 * known to have been, `0x02` the client does not track this.
 */
export type KeySecurityByte = 0x00 | 0x01 | 0x02

export type NcryptsecInfo = {
  logN: number
  keySecurityByte: KeySecurityByte
}

// Constants

/** 64 MiB and about 100 ms on a fast computer; the NIP's example value. */
export const DEFAULT_LOG_N = 16
/** 1 GiB. Above this scrypt needs more memory than JavaScript runtimes give it. */
export const MAX_LOG_N = 20

const PREFIX = 'ncryptsec'
const VERSION = 0x02
const SALT_LENGTH = 16
const NONCE_LENGTH = 24
const PAYLOAD_LENGTH = 91
const BECH32_MAX_SIZE = 200

// Helpers

type Parts = {
  logN: number
  salt: Uint8Array
  nonce: Uint8Array
  keySecurityByte: KeySecurityByte
  ciphertext: Uint8Array
}

const isKeySecurityByte = (value: number): value is KeySecurityByte => value === 0x00 || value === 0x01 || value === 0x02

function scryptOptions(logN: number) {
  return { N: 2 ** logN, r: 8, p: 1, dkLen: 32, maxmem: 128 * 8 * 2 ** MAX_LOG_N + 1024 }
}

// NFKC-normalized, so the same password typed on another device (another
// keyboard, composed or decomposed accents) gives the same key.
function passwordBytes(password: string): Uint8Array {
  return utf8Encoder.encode(password.normalize('NFKC'))
}

function checkLogN(logN: number): void {
  if (!Number.isInteger(logN) || logN < 1 || logN > MAX_LOG_N) {
    throw new Nip49Error(`log_n must be an integer from 1 to ${MAX_LOG_N}, got ${logN}`, 'NIP49_UNSUPPORTED')
  }
}

function checkInput(secretKey: Uint8Array, logN: number, keySecurityByte: number): void {
  if (!(secretKey instanceof Uint8Array) || secretKey.length !== 32) {
    throw new Nip49Error('secret key must be 32 bytes', 'NIP49_INVALID_KEY')
  }
  checkLogN(logN)
  if (!isKeySecurityByte(keySecurityByte)) {
    throw new Nip49Error(`key security byte must be 0x00, 0x01 or 0x02, got ${keySecurityByte}`, 'NIP49_UNSUPPORTED')
  }
}

function seal(key: Uint8Array, secretKey: Uint8Array, parts: Omit<Parts, 'ciphertext'>): string {
  const associatedData = Uint8Array.of(parts.keySecurityByte)
  let ciphertext: Uint8Array
  try {
    ciphertext = xchacha20poly1305(key, parts.nonce, associatedData).encrypt(secretKey)
  } finally {
    key.fill(0)
  }
  const payload = concatBytes(Uint8Array.of(VERSION, parts.logN), parts.salt, parts.nonce, associatedData, ciphertext)
  return bech32.encode(PREFIX, bech32.toWords(payload), BECH32_MAX_SIZE)
}

function parse(ncryptsec: string): Parts {
  let payload: Uint8Array
  try {
    const { prefix, words } = bech32.decode(ncryptsec as `${string}1${string}`, BECH32_MAX_SIZE)
    if (prefix !== PREFIX) throw new Error('wrong prefix')
    payload = bech32.fromWords(words)
  } catch {
    throw new Nip49Error('not an ncryptsec string', 'NIP49_MALFORMED')
  }
  if (payload.length !== PAYLOAD_LENGTH) {
    throw new Nip49Error(`ncryptsec must decode to ${PAYLOAD_LENGTH} bytes, got ${payload.length}`, 'NIP49_MALFORMED')
  }
  if (payload[0] !== VERSION) throw new Nip49Error(`unsupported ncryptsec version ${payload[0]}`, 'NIP49_UNSUPPORTED')
  const logN = payload[1]
  checkLogN(logN)
  const keySecurityByte = payload[2 + SALT_LENGTH + NONCE_LENGTH]
  if (!isKeySecurityByte(keySecurityByte)) {
    throw new Nip49Error(`unknown key security byte ${keySecurityByte}`, 'NIP49_UNSUPPORTED')
  }
  return {
    logN,
    salt: payload.subarray(2, 2 + SALT_LENGTH),
    nonce: payload.subarray(2 + SALT_LENGTH, 2 + SALT_LENGTH + NONCE_LENGTH),
    keySecurityByte,
    ciphertext: payload.subarray(2 + SALT_LENGTH + NONCE_LENGTH + 1),
  }
}

function open(key: Uint8Array, parts: Parts): Uint8Array {
  try {
    return xchacha20poly1305(key, parts.nonce, Uint8Array.of(parts.keySecurityByte)).decrypt(parts.ciphertext)
  } catch {
    throw new Nip49Error('wrong password or corrupted ncryptsec', 'NIP49_WRONG_PASSWORD')
  } finally {
    key.fill(0)
  }
}

// Public API

/**
 * Encrypt a secret key with a password into an `ncryptsec1...` string.
 *
 * scrypt (2^logN rounds, r = 8, p = 1) turns the NFKC-normalized password and
 * a random 16-byte salt into the key; XChaCha20-Poly1305 with a random
 * 24-byte nonce seals the secret key, with the key security byte as
 * associated data. Each log_n step doubles the memory and time: 16 needs
 * 64 MiB and about 100 ms on a fast computer, 20 needs 1 GiB.
 *
 * Blocks the thread until scrypt is done. Use {@link encryptAsync} where that
 * matters, or run it in a worker.
 */
export function encrypt(
  secretKey: Uint8Array,
  password: string,
  logN = DEFAULT_LOG_N,
  keySecurityByte: KeySecurityByte = 0x02,
): string {
  checkInput(secretKey, logN, keySecurityByte)
  const salt = randomBytes(SALT_LENGTH)
  const nonce = randomBytes(NONCE_LENGTH)
  const key = scrypt(passwordBytes(password), salt, scryptOptions(logN))
  return seal(key, secretKey, { logN, salt, nonce, keySecurityByte })
}

/**
 * Decrypt an `ncryptsec1...` string with its password. Returns the 32-byte
 * secret key. Throws {@link Nip49Error} with code `NIP49_WRONG_PASSWORD` when
 * the password is wrong or the data is damaged, `NIP49_MALFORMED` when the
 * string is not an ncryptsec, and `NIP49_UNSUPPORTED` for an unknown version
 * or a log_n above {@link MAX_LOG_N}.
 *
 * Blocks the thread until scrypt is done; see {@link decryptAsync}.
 */
export function decrypt(ncryptsec: string, password: string): Uint8Array {
  const parts = parse(ncryptsec)
  return open(scrypt(passwordBytes(password), parts.salt, scryptOptions(parts.logN)), parts)
}

/**
 * Same as {@link encrypt}, through scrypt's asynchronous variant, which yields
 * to the event loop every few milliseconds instead of blocking throughout.
 */
export async function encryptAsync(
  secretKey: Uint8Array,
  password: string,
  logN = DEFAULT_LOG_N,
  keySecurityByte: KeySecurityByte = 0x02,
): Promise<string> {
  checkInput(secretKey, logN, keySecurityByte)
  const salt = randomBytes(SALT_LENGTH)
  const nonce = randomBytes(NONCE_LENGTH)
  const key = await scryptAsync(passwordBytes(password), salt, scryptOptions(logN))
  return seal(key, secretKey, { logN, salt, nonce, keySecurityByte })
}

/** Same as {@link decrypt}, through scrypt's asynchronous variant. */
export async function decryptAsync(ncryptsec: string, password: string): Promise<Uint8Array> {
  const parts = parse(ncryptsec)
  return open(await scryptAsync(passwordBytes(password), parts.salt, scryptOptions(parts.logN)), parts)
}

/**
 * Read log_n and the key security byte of an `ncryptsec1...` string without
 * the password, e.g. to warn before a slow decryption. Throws the same
 * `NIP49_MALFORMED` and `NIP49_UNSUPPORTED` errors as {@link decrypt}.
 */
export function inspect(ncryptsec: string): NcryptsecInfo {
  const { logN, keySecurityByte } = parse(ncryptsec)
  return { logN, keySecurityByte }
}
