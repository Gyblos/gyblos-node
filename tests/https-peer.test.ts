import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import test from 'node:test';

import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import {
  CONTROL_ALPN,
  FREE_EXECUTION,
  FREE_STREAM,
  GYBLOS_ALPN,
  RECEIPT_CHANNEL,
} from '@gyblos/protocol/constants';
import {
  HTTPS_PEER,
  HTTPS_PEER_ROLES,
  httpsPeerProofBytes,
  parseHttpsOrigin,
  verifyHttpsPeerProof,
  type HttpsPeerBinding,
} from '@gyblos/protocol/https-peer';
import { PublicRecordError } from '@gyblos/protocol/public-validation';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { SESSION_TOP_UP } from '@gyblos/protocol/session-top-up';
import vector from '@gyblos/protocol/vectors/https-peer-v1.json' with { type: 'json' };

import { receiptSigner } from './support/receipt-fixture';

const { BUYER, SELLER } = HTTPS_PEER_ROLES;
const peer: HttpsPeerBinding = vector.binding;

void test('HTTPS peers agree on one exporter and request vocabulary', () => {
  assert.deepEqual(HTTPS_PEER_ROLES, { BUYER: 'buyer', SELLER: 'seller' });
  assert.equal(HTTPS_PEER.exporterLabel, 'EXPORTER-Channel-Binding');
  assert.equal(HTTPS_PEER.exporterLength, 32);
  assert.equal(HTTPS_PEER.domain, 'gyblos/https-peer/v1\n');
  assert.equal(HTTPS_PEER.method, 'POST');
  assert.equal(HTTPS_PEER.connectPath, '/v1/peer/connect');
  assert.equal(HTTPS_PEER.streamPath, '/v1/peer/stream');
  assert.equal(HTTPS_PEER.buyerHeader, 'x-gyblos-buyer-node');
  assert.equal(HTTPS_PEER.alpnHeader, 'x-gyblos-alpn');
  assert.equal(HTTPS_PEER.proofHeader, 'x-gyblos-proof');
});

void test('HTTPS origins are canonical lowercase public DNS names on implicit port 443', () => {
  const label = 'x'.repeat(63);
  const longest = 'https://' + [label, label, label, 't'.repeat(61)].join('.');
  assert.equal(longest.length, HTTPS_PEER.maxOriginCharacters);
  for (const origin of [
    'https://infer.example.com',
    'https://2.gpu-1.example.org',
    'https://x.co',
    longest,
  ])
    assert.equal(parseHttpsOrigin(origin), origin);
  for (const value of [
    null,
    true,
    123,
    [],
    {},
    new URL(peer.origin),
    'https:',
    'http://example.com',
    'https://eXample.com',
    'HTTPS://example.com',
    ' https://example.com',
    'https://example.com\n',
    'https://%65xample.com',
    'https://héllo.example.com',
    'https://gpu。example.com',
    'https://.example.com',
    'https://example..com',
    'https://gpu-.example.com',
    'https://-gpu.example.com',
    'https://gpu_.example.com',
    'https://user:token@example.com',
    'https://@example.com',
    'https://example.com\\evil',
    'https://example.com?',
    'https://example.com#',
    'https://example.com/',
    'https://example.com/v1',
    'https://example.com.',
    'https://example.com:443',
    'https://example.com:8443',
    'https://example.com:',
    'https://' + label + 'a.com',
    longest + 't',
  ])
    assert.throws(() => parseHttpsOrigin(value), PublicRecordError);
});

void test('HTTPS origins reject literals, local hosts and reserved DNS suffixes', () => {
  for (const host of [
    'localhost',
    'gpu',
    '127.0.0.1',
    '8.8.8.8',
    '0x7f.1',
    '127.1',
    '0177.0.0.1',
    '2130706433',
    '[::1]',
    '[2606:4700:4700::1111]',
    'gpu.123',
    'gpu.localhost',
    'gpu.local',
    'gpu.localdomain',
    'gpu.home.arpa',
    'gpu.lan',
    'gpu.internal',
    'gpu.onion',
    'gpu.test',
    'gpu.invalid',
    'gpu.example',
    'gpu.alt',
    'gpu.private',
  ])
    assert.throws(() => parseHttpsOrigin('https://' + host), PublicRecordError);
});

void test('both peer roles reproduce the independent Ed25519 proof vector', async () => {
  assert.equal(vector.domain, HTTPS_PEER.domain);
  assert.equal(vector.cases.length, 2);
  for (const role of [BUYER, SELLER]) {
    const entry = vector.cases.find((item) => item.role === role);
    assert.ok(entry);
    const bytes = httpsPeerProofBytes(role, peer);
    assert.equal(Buffer.from(bytes).toString('hex'), entry.signingHex);
    const id = role === BUYER ? peer.buyerNodeId : peer.sellerNodeId;
    const key = createPublicKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: Buffer.from(id, 'hex').toString('base64url'),
      },
      format: 'jwk',
    });
    assert.ok(verify(null, bytes, key, Buffer.from(entry.signature, 'hex')));
    assert.equal(await verifyHttpsPeerProof(role, peer, entry.signature), true);
  }
});

void test('an exporter proof cannot move to a different connection, origin, protocol, signer or role', async () => {
  const buyer = receiptSigner();
  const seller = receiptSigner();
  const bound = {
    ...peer,
    buyerNodeId: buyer.nodeId,
    sellerNodeId: seller.nodeId,
  };
  const bytes = httpsPeerProofBytes(BUYER, bound);
  const signature = (await buyer.sign(bytes)).toString('hex');
  assert.ok(await verifyHttpsPeerProof(BUYER, bound, signature));
  assert.equal(await verifyHttpsPeerProof(SELLER, bound, signature), false);
  const other = (await seller.sign(bytes)).toString('hex');
  assert.equal(await verifyHttpsPeerProof(BUYER, bound, other), false);
  assert.equal(await verifyHttpsPeerProof(SELLER, bound, other), false);
  for (const change of [
    { binding: 'aa'.repeat(32) },
    { origin: 'https://other.example.org' },
    { alpn: FREE_STREAM.alpn },
    { buyerNodeId: peer.buyerNodeId },
    { sellerNodeId: peer.sellerNodeId },
    { buyerNodeId: seller.nodeId, sellerNodeId: buyer.nodeId },
  ])
    assert.equal(
      await verifyHttpsPeerProof(BUYER, { ...bound, ...change }, signature),
      false,
    );
});

void test('only registered Gyblos channel identifiers can enter the proof', () => {
  for (const alpn of [
    GYBLOS_ALPN,
    CONTROL_ALPN,
    FREE_EXECUTION.alpn,
    FREE_STREAM.alpn,
    RECEIPT_CHANNEL.alpn,
    BATCH_CHANNEL.alpn,
    SESSION_BLOCKS.alpn,
    SESSION_BLOCKS.windowAlpn,
    SESSION_STOP.alpn,
    SESSION_TOP_UP.alpn,
  ])
    assert.doesNotThrow(() => httpsPeerProofBytes(SELLER, { ...peer, alpn }));
  for (const alpn of [
    '',
    'h2',
    'gyblos/session/5',
    'gyblos/http/2',
    'gyblos/unknown/1',
    CONTROL_ALPN + '\n',
  ])
    assert.throws(
      () => httpsPeerProofBytes(BUYER, { ...peer, alpn }),
      PublicRecordError,
    );
});

void test('strict public identities, binding shape and lowercase signature encoding are required', async () => {
  const sample = vector.cases.find((item) => item.role === BUYER);
  assert.ok(sample);
  const { signature } = sample;
  for (const value of [
    '',
    null,
    {},
    signature.slice(2),
    signature + '00',
    signature.toUpperCase(),
    'g'.repeat(128),
    Buffer.from(signature, 'hex'),
  ])
    assert.equal(await verifyHttpsPeerProof(BUYER, peer, value), false);
  for (const change of [
    { binding: peer.binding.toUpperCase() },
    { binding: peer.binding.slice(2) },
    { binding: 'x'.repeat(64) },
    { sellerNodeId: peer.sellerNodeId.toUpperCase() },
    { buyerNodeId: peer.buyerNodeId.slice(2) },
    { buyerNodeId: 'g'.repeat(64) },
    { origin: peer.origin + '/' },
    { role: SELLER },
    { unexpected: true },
  ]) {
    const malformed = { ...peer, ...change };
    assert.throws(
      () => httpsPeerProofBytes(BUYER, malformed),
      PublicRecordError,
    );
    assert.equal(
      await verifyHttpsPeerProof(BUYER, malformed, signature),
      false,
    );
  }
  const accessor = Object.defineProperty({ ...peer }, 'binding', {
    get: () => assert.fail('getter'),
  });
  assert.throws(() => httpsPeerProofBytes(BUYER, accessor), PublicRecordError);
});
