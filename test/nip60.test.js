import assert from 'node:assert/strict'
import { test } from 'node:test'
import { finalizeEvent, generateSecretKey, nip44, nip60 } from 'nostr-core'

const sk = generateSecretKey()
const token = (amount) => ({
  mint: 'https://mint.example',
  proofs: [{ id: 'id', amount, secret: 'secret', C: 'C' }],
})

test('NIP-60 writes numeric proof amounts and reads legacy text amounts', () => {
  const event = nip60.createTokenEvent(token({ toJSON: () => '8' }), sk)
  const key = nip44.getConversationKey(sk, event.pubkey)
  assert.equal(JSON.parse(nip44.decrypt(event.content, key)).proofs[0].amount, 8)
  assert.equal(nip60.parseTokenEvent(event, sk).proofs[0].amount, 8)

  const content = nip44.encrypt(JSON.stringify(token('16')), key)
  const legacy = finalizeEvent({ ...event, content }, sk)
  assert.equal(nip60.parseTokenEvent(legacy, sk).proofs[0].amount, 16)
})

test('NIP-60 rejects unsafe decimal proof amounts', () => {
  const unsafe = token('9007199254740993')
  assert.throws(() => nip60.createTokenEvent(unsafe, sk), /Invalid Cashu proof: amount/)
})
