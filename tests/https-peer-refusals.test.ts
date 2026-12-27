import assert from 'node:assert/strict';
import { connect } from 'node:http2';
import { test } from 'node:test';

import { CONTROL_ALPN, CONTROL_CODES } from '@gyblos/protocol/constants';
import { createHttpsBuyer, HTTPS_FAILURES } from '@gyblos/transport-https';
import {
  controlRefusal,
  refusalClose,
  sellerWaitMs,
} from '@gyblos/transport-iroh/control-refusal';

import { withHome } from './support/cut-process';
import { peerPair } from './support/https-peer';

const alpn = [...Buffer.from(CONTROL_ALPN)];

void test('a TLS certificate refusal cannot authorize a fallback as if the HTTPS peer were offline', () =>
  withHome(async (home) => {
    const pair = await peerPair(home);
    const untrusted = createHttpsBuyer(pair.buyer, (_origin, options) =>
      connect('https://' + pair.server.boundSockets()[0], options),
    );
    try {
      await assert.rejects(untrusted.connect(pair.destination, alpn), {
        code: HTTPS_FAILURES.PEER,
      });
      await pair.server.close();
      await assert.rejects(pair.client.connect(pair.destination, alpn), {
        code: HTTPS_FAILURES.CONNECT,
      });
    } finally {
      await untrusted.close();
      await pair.close();
    }
  }));

void test('a control refusal on authenticated HTTPS preserves the busy outcome or bounded wait', () =>
  withHome(async (home) => {
    const pair = await peerPair(home);
    try {
      for (const waitMs of [undefined, 23000, 99999]) {
        const connecting = pair.client.connect(pair.destination, alpn);
        const incoming = await pair.server.acceptNext();
        assert.ok(incoming);
        const [seller, buyer] = await Promise.all([
          (await incoming.accept()).connect(),
          connecting,
        ]);
        seller.close(...refusalClose(CONTROL_ALPN, waitMs));
        await buyer.closed();
        const reason = controlRefusal(
          buyer.closeReason(),
          pair.client,
          pair.seller.nodeId,
        );
        assert.equal(
          reason?.code,
          waitMs === undefined ? CONTROL_CODES.BUSY : CONTROL_CODES.LIMIT,
        );
        assert.equal(
          sellerWaitMs(reason),
          waitMs === undefined ? undefined : Math.min(waitMs, 60000),
        );
      }
    } finally {
      await pair.close();
    }
  }));

void test('the buyer honors admission limits even when the seller closes immediately after signing', () =>
  withHome(async (home) => {
    const pair = await peerPair(home);
    try {
      const connecting = pair.client.connect(pair.destination, alpn);
      const incoming = await pair.server.acceptNext();
      assert.ok(incoming);
      const seller = await (await incoming.accept()).connect();
      seller.close(...refusalClose(CONTROL_ALPN, 3200));
      const buyer = await connecting;
      await buyer.closed();
      assert.equal(
        sellerWaitMs(
          controlRefusal(buyer.closeReason(), pair.client, pair.seller.nodeId),
        ),
        3200,
      );
    } finally {
      await pair.close();
    }
  }));

void test('a nonstandard HTTPS close is an unknown outcome and transmits no application text', () =>
  withHome(async (home) => {
    const pair = await peerPair(home);
    try {
      const connecting = pair.client.connect(pair.destination, alpn);
      const incoming = await pair.server.acceptNext();
      assert.ok(incoming);
      const [seller, buyer] = await Promise.all([
        (await incoming.accept()).connect(),
        connecting,
      ]);
      seller.close(refusalClose(CONTROL_ALPN, 1)[0], [
        ...Buffer.from('SYNTHETIC_PRIVATE_DATA'),
      ]);
      const reason = await buyer.closed();
      assert.doesNotMatch(reason, /SYNTHETIC_PRIVATE_DATA/);
      assert.equal(
        controlRefusal(buyer.closeReason(), pair.client, pair.seller.nodeId),
        undefined,
      );
    } finally {
      await pair.close();
    }
  }));
