import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { connect, type SecureClientSessionOptions } from 'node:http2';
import { join } from 'node:path';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import {
  detachedSignerFromNodeSecret,
  nodeIdFromAddress,
} from '@gyblos/identity';
import { CONTROL_ALPN } from '@gyblos/protocol/constants';
import {
  bindHttpsSeller,
  createHttpsBuyer,
  httpsDestination,
} from '@gyblos/transport-https';

export const HTTPS_TEST_ORIGIN = 'https://infer.example.com';

export async function peerIdentity(secret = randomBytes(32)) {
  const signer = await detachedSignerFromNodeSecret(secret);
  return {
    nodeId: nodeIdFromAddress(signer.address),
    signer: signer.signDetached,
  };
}

export async function peerCredentials(home: string) {
  const path = join(home, 'ephemeral-tls.pem');
  const hostname = new URL(HTTPS_TEST_ORIGIN).hostname;
  const cert = execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=' + hostname,
      '-addext',
      'subjectAltName=DNS:' + hostname,
      '-keyout',
      path,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const key = await readFile(path);
  return { cert, key };
}

export function loopbackDial(socket: string, ca: Buffer) {
  return (origin: string, options: SecureClientSessionOptions) =>
    connect('https://' + socket, {
      ...options,
      servername: new URL(origin).hostname,
      ca,
    });
}

export async function peerPair(
  home: string,
  alpns: readonly string[] = [CONTROL_ALPN],
  sellerSecret = randomBytes(32),
) {
  const credentials = await peerCredentials(home);
  const seller = await peerIdentity(sellerSecret);
  const buyer = await peerIdentity();
  const server = await bindHttpsSeller({
    ...seller,
    ...credentials,
    origin: HTTPS_TEST_ORIGIN,
    host: '127.0.0.1',
    port: 0,
    alpns,
    limits: TRANSPORT_LIMITS,
  });
  const dial = loopbackDial(server.boundSockets()[0]!, credentials.cert);
  const client = createHttpsBuyer(buyer, dial);
  const destination = httpsDestination(seller.nodeId, HTTPS_TEST_ORIGIN);
  return {
    client,
    server,
    seller,
    buyer,
    destination,
    dial,
    async close() {
      await Promise.all([client.close(), server.close()]);
    },
  };
}
