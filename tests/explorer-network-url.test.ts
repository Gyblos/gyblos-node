import assert from 'node:assert/strict';
import test from 'node:test';

import { NETWORKS } from '@gyblos/explorer/config';
import { COOKIE, NETWORK, PAGES } from '@gyblos/explorer/constants';
import {
  publishedPath,
  requestedNetwork,
  urlNetwork,
  urlNetworkCookie,
} from '@gyblos/explorer/network';
import { networkSwitchHref } from '@gyblos/explorer/network-switch';

const ADDRESS = '/addresses/BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb';

void test('the network in the address is read only when it names a known network exactly', () => {
  assert.equal(NETWORK.param, 'network');
  assert.equal(urlNetwork('devnet'), 'devnet');
  assert.equal(urlNetwork('mainnet'), 'mainnet');
  for (const value of [null, undefined, '', 'Devnet', 'testnet', ' devnet'])
    assert.equal(urlNetwork(value), null, String(value));
});

void test('a valid network in the address becomes the network cookie, kept for the next pages', () => {
  const cookie = urlNetworkCookie(
    new URLSearchParams({ [NETWORK.param]: 'devnet', other: 'x' }),
    true,
  );
  assert.deepEqual(cookie, {
    name: NETWORK.cookie,
    value: 'devnet',
    path: '/',
    maxAge: COOKIE.maxAgeSeconds,
    sameSite: 'lax',
    secure: true,
  });
  assert.equal(requestedNetwork(cookie?.value, true).id, 'devnet');
  assert.equal(
    urlNetworkCookie(new URLSearchParams({ [NETWORK.param]: 'mainnet' }), false)
      ?.secure,
    false,
  );
});

void test('without a valid network in the address the cookie is left alone', () => {
  for (const query of ['', 'network=testnet', 'network=', 'other=devnet'])
    assert.equal(
      urlNetworkCookie(new URLSearchParams(query), true),
      null,
      query,
    );
});

void test('a network chosen in the header drops the network the address named', () => {
  const href = (path: string, query: Record<string, string>) =>
    networkSwitchHref(path, new URLSearchParams(query));
  assert.equal(href(ADDRESS, { [NETWORK.param]: 'devnet' }), ADDRESS);
  assert.equal(
    href(PAGES.stats, { [NETWORK.param]: 'mainnet', range: '30' }),
    `${PAGES.stats}?range=30`,
  );
  assert.equal(
    href('/sellers/node', { [NETWORK.param]: 'devnet' }),
    networkSwitchHref('/sellers/node', new URLSearchParams()),
  );
});

void test('a published page address opens the same network without a cookie', () => {
  assert.equal(publishedPath(ADDRESS, NETWORKS.mainnet), ADDRESS);
  for (const network of Object.values(NETWORKS)) {
    const { pathname, searchParams } = new URL(
      publishedPath(ADDRESS, network),
      'https://explorer.gyblos.com',
    );
    const cookie = urlNetworkCookie(searchParams, true);
    assert.equal(pathname, ADDRESS);
    assert.equal(requestedNetwork(cookie?.value, true).id, network.id);
  }
});
