import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'

import {
  nip55, nip19, Nip55Error,
  finalizeEvent, generateSecretKey, getPublicKey, verifyEventSignature, verifiedSymbol,
} from '../dist/index.js'
import type { EventTemplate } from '../dist/index.js'

const user = generateSecretKey()
const userPubkey = getPublicKey(user)
const otherPubkey = getPublicKey(generateSecretKey())
const CALLBACK = 'https://app.example/#result='

const template = (): EventTemplate => ({ kind: 1, content: 'hello?&=# ü', tags: [['t', 'nostr']], created_at: 1_700_000_000 })
const payloadOf = (url: string) => decodeURIComponent(url.slice('nostrsigner:'.length, url.indexOf('?')))
const queryOf = (url: string) => new URLSearchParams(url.slice(url.indexOf('?') + 1))

function codeOf(fn: () => unknown): string {
  try {
    fn()
  } catch (err) {
    assert.ok(err instanceof Nip55Error, `expected a Nip55Error, got ${err}`)
    return err.code
  }
  return 'no error'
}

// URL building

test('nip55: get_public_key URL with permissions and callback', () => {
  const permissions = [{ type: 'sign_event', kind: 1 }, { type: 'nip44_decrypt' }]
  const url = nip55.buildSignerUrl({ type: 'get_public_key', permissions }, { callbackUrl: CALLBACK })
  assert.ok(url.startsWith('nostrsigner:?'))
  const params = queryOf(url)
  assert.equal(params.get('type'), 'get_public_key')
  assert.deepEqual(JSON.parse(params.get('permissions')!), permissions)
  assert.equal(params.get('callbackUrl'), CALLBACK)
  assert.equal(params.get('returnType'), null)
  assert.equal(params.get('compressionType'), null)
  // The callback's "#" is percent-encoded, so it does not end the link.
  assert.ok(!url.includes('#'))
  // Nothing optional: just the type (the signer copies the result to the clipboard).
  assert.equal(nip55.buildSignerUrl({ type: 'get_public_key' }), 'nostrsigner:?type=get_public_key')
  assert.equal(nip55.buildSignerUrl({ type: 'get_public_key', permissions: [] }), 'nostrsigner:?type=get_public_key')
})

test('nip55: sign_event URL carries the event, the current user, return and compression type', () => {
  const event = { ...template(), pubkey: userPubkey }
  const url = nip55.buildSignerUrl(
    { type: 'sign_event', event, currentUser: userPubkey },
    { callbackUrl: CALLBACK, returnType: 'event', compressionType: 'gzip' },
  )
  // The payload is encodeURIComponent(JSON.stringify(event)), as in the NIP's example.
  assert.ok(url.startsWith(`nostrsigner:${encodeURIComponent(JSON.stringify(event))}?`))
  assert.deepEqual(JSON.parse(payloadOf(url)), event)
  const params = queryOf(url)
  assert.equal(params.get('type'), 'sign_event')
  assert.equal(params.get('current_user'), userPubkey)
  assert.equal(params.get('returnType'), 'event')
  assert.equal(params.get('compressionType'), 'gzip')
  assert.equal(params.get('callbackUrl'), CALLBACK)
  // Defaults: signature, no compression, no current user, no callback.
  const plain = nip55.buildSignerUrl({ type: 'sign_event', event: template() })
  assert.deepEqual(JSON.parse(payloadOf(plain)), template())
  const defaults = queryOf(plain)
  assert.equal(defaults.get('returnType'), 'signature')
  assert.equal(defaults.get('compressionType'), 'none')
  assert.equal(defaults.get('current_user'), null)
  assert.equal(defaults.get('callbackUrl'), null)
})

test('nip55: encrypt URLs carry the plaintext and the other pubkey', () => {
  for (const type of ['nip04_encrypt', 'nip44_encrypt'] as const) {
    const url = nip55.buildSignerUrl({ type, plaintext: 'hello world & more?', pubkey: otherPubkey, currentUser: userPubkey }, { callbackUrl: CALLBACK })
    assert.equal(payloadOf(url), 'hello world & more?')
    const params = queryOf(url)
    assert.equal(params.get('type'), type)
    assert.equal(params.get('pubkey'), otherPubkey)
    assert.equal(params.get('current_user'), userPubkey)
    assert.equal(params.get('callbackUrl'), CALLBACK)
    assert.equal(params.get('returnType'), null)
  }
})

test('nip55: decrypt URLs carry the ciphertext and the other pubkey', () => {
  for (const type of ['nip04_decrypt', 'nip44_decrypt'] as const) {
    const ciphertext = 'AmX+c/Q=?iv=abc+d=='
    const url = nip55.buildSignerUrl({ type, ciphertext, pubkey: otherPubkey })
    assert.ok(url.startsWith(`nostrsigner:${encodeURIComponent(ciphertext)}?`))
    assert.equal(payloadOf(url), ciphertext)
    const params = queryOf(url)
    assert.equal(params.get('type'), type)
    assert.equal(params.get('pubkey'), otherPubkey)
    assert.equal(params.get('current_user'), null)
  }
})

test('nip55: decrypt_zap_event URL carries the zap event', () => {
  const zap = finalizeEvent({ kind: 9735, content: '', tags: [['p', otherPubkey]], created_at: 1 }, user)
  const url = nip55.buildSignerUrl({ type: 'decrypt_zap_event', event: zap, currentUser: userPubkey }, { callbackUrl: CALLBACK })
  assert.deepEqual(JSON.parse(payloadOf(url)), JSON.parse(JSON.stringify(zap)))
  const params = queryOf(url)
  assert.equal(params.get('type'), 'decrypt_zap_event')
  assert.equal(params.get('current_user'), userPubkey)
})

test('nip55: invalid requests are refused', () => {
  assert.equal(codeOf(() => nip55.buildSignerUrl({ type: 'nip44_encrypt', plaintext: 'x', pubkey: nip19.npubEncode(otherPubkey) })), 'NIP55_INVALID_REQUEST')
  assert.equal(codeOf(() => nip55.buildSignerUrl({ type: 'nip04_decrypt', ciphertext: 'x', pubkey: '' })), 'NIP55_INVALID_REQUEST')
  assert.equal(codeOf(() => nip55.buildSignerUrl({ type: 'sign_event', event: template(), currentUser: 'abc' })), 'NIP55_INVALID_REQUEST')
  assert.equal(codeOf(() => nip55.buildSignerUrl({ type: 'sign_psbt' } as never)), 'NIP55_INVALID_REQUEST')
})

// Result parsing

test('nip55: the result is read from the callback URL, percent-decoded', () => {
  const sig = 'ab'.repeat(64)
  assert.equal(nip55.parseSignerCallback(`${CALLBACK}${sig}`, CALLBACK), sig)
  // Amber appends Uri.encode(result).
  const json = JSON.stringify({ id: 'x', content: 'a b/c?&=#ü' })
  assert.equal(nip55.parseSignerCallback(`${CALLBACK}${encodeURIComponent(json)}`, CALLBACK), json)
  // Base64 survives raw and encoded.
  assert.equal(nip55.parseSignerCallback(`${CALLBACK}Signer1H4sI+ab/cd==`, CALLBACK), 'Signer1H4sI+ab/cd==')
  assert.equal(nip55.parseSignerCallback(`${CALLBACK}Signer1H4sI%2Bab%2Fcd%3D%3D`, CALLBACK), 'Signer1H4sI+ab/cd==')
  // Nothing appended; other URLs are not answers.
  assert.equal(nip55.parseSignerCallback(CALLBACK, CALLBACK), '')
  assert.equal(nip55.parseSignerCallback('https://app.example/#other', CALLBACK), null)
  assert.equal(nip55.parseSignerCallback('https://app.example/', CALLBACK), null)
  assert.equal(codeOf(() => nip55.parseSignerCallback(`${CALLBACK}%E0%A4%A`, CALLBACK)), 'NIP55_INVALID_RESULT')
})

test('nip55: gzipped results are decompressed, others pass through', async () => {
  const signed = finalizeEvent(template(), user)
  const json = JSON.stringify(signed)
  const gz = gzipSync(Buffer.from(json))
  assert.equal(await nip55.decodeSignerResult(`Signer1${gz.toString('base64')}`), json)
  assert.equal(await nip55.decodeSignerResult(`Signer1${gz.toString('base64url')}`), json)
  assert.equal(await nip55.decodeSignerResult(signed.sig), signed.sig)
  assert.equal(await nip55.decodeSignerResult(json), json)
  assert.equal(await nip55.decodeSignerResult(''), '')
  await assert.rejects(nip55.decodeSignerResult('Signer1!!!'), (err: Nip55Error) => err instanceof Nip55Error && err.code === 'NIP55_INVALID_RESULT')
  await assert.rejects(nip55.decodeSignerResult(`Signer1${Buffer.from('not gzip').toString('base64')}`), (err: Nip55Error) => err.code === 'NIP55_INVALID_RESULT')
})

test('nip55: get_public_key results are hex or npub; an empty result means rejected', () => {
  assert.equal(nip55.parsePublicKeyResult(userPubkey), userPubkey)
  assert.equal(nip55.parsePublicKeyResult(nip19.npubEncode(userPubkey)), userPubkey)
  assert.equal(nip55.parsePublicKeyResult(` ${userPubkey}\n`), userPubkey)
  assert.equal(codeOf(() => nip55.parsePublicKeyResult('')), 'NIP55_REJECTED')
  assert.equal(codeOf(() => nip55.parsePublicKeyResult('   ')), 'NIP55_REJECTED')
  assert.equal(codeOf(() => nip55.parsePublicKeyResult('nonsense')), 'NIP55_INVALID_RESULT')
  assert.equal(codeOf(() => nip55.parsePublicKeyResult(nip19.noteEncode(userPubkey))), 'NIP55_INVALID_RESULT')
  assert.equal(codeOf(() => nip55.parsePublicKeyResult(userPubkey.slice(1))), 'NIP55_INVALID_RESULT')
})

test('nip55: sign_event results, a bare signature or the signed event, give a verified event', async () => {
  const event = { ...template(), pubkey: userPubkey }
  const signed = finalizeEvent(template(), user)

  const fromSignature = nip55.parseSignEventResult(signed.sig, event)
  assert.equal(fromSignature.id, signed.id)
  assert.equal(fromSignature[verifiedSymbol], true)
  assert.ok(verifyEventSignature(fromSignature))

  const fromEvent = nip55.parseSignEventResult(JSON.stringify(signed), event)
  assert.deepEqual(fromEvent, signed)

  // returnType 'event' with compressionType 'gzip'.
  const gz = `Signer1${gzipSync(Buffer.from(JSON.stringify(signed))).toString('base64')}`
  assert.equal(nip55.parseSignEventResult(await nip55.decodeSignerResult(gz), event).id, signed.id)

  // End to end through the callback URL, encoded the way Amber does it.
  const url = `${CALLBACK}${encodeURIComponent(JSON.stringify(signed))}`
  assert.equal(nip55.parseSignEventResult(nip55.parseSignerCallback(url, CALLBACK)!, event).id, signed.id)
})

test('nip55: sign_event results for another key, another event or with a bad signature are refused', () => {
  const event = { ...template(), pubkey: userPubkey }
  const byOther = finalizeEvent(template(), generateSecretKey())
  const changed = finalizeEvent({ ...template(), content: 'changed' }, user)
  const forged = { ...finalizeEvent(template(), user), id: changed.id }
  assert.equal(codeOf(() => nip55.parseSignEventResult(JSON.stringify(byOther), event)), 'NIP55_MISMATCH')
  assert.equal(codeOf(() => nip55.parseSignEventResult(byOther.sig, event)), 'NIP55_MISMATCH')
  assert.equal(codeOf(() => nip55.parseSignEventResult(JSON.stringify(changed), event)), 'NIP55_MISMATCH')
  assert.equal(codeOf(() => nip55.parseSignEventResult(changed.sig, event)), 'NIP55_MISMATCH')
  assert.equal(codeOf(() => nip55.parseSignEventResult(JSON.stringify(forged), event)), 'NIP55_MISMATCH')
  assert.equal(codeOf(() => nip55.parseSignEventResult('', event)), 'NIP55_REJECTED')
  assert.equal(codeOf(() => nip55.parseSignEventResult('not json', event)), 'NIP55_INVALID_RESULT')
  assert.equal(codeOf(() => nip55.parseSignEventResult('{"kind":1}', event)), 'NIP55_INVALID_RESULT')
  assert.equal(codeOf(() => nip55.parseSignEventResult('[]', event)), 'NIP55_INVALID_RESULT')
})
