import assert from 'node:assert/strict';
import test from 'node:test';

import { catalogModelRoutes } from '@gyblos/buyer/catalog-routes';

import { announced } from './support/catalog-routes-fixtures';

const PAID = { free: false, inputAtomicPerMtok: '5', outputAtomicPerMtok: '5' };

void test('a free buyer lists only models with a free offer, and says so on each route', () => {
  const routes = catalogModelRoutes(
    [announced('qwen3', { variant: '0.6b' }), announced('llama', PAID)],
    512,
    false,
  );
  assert.deepEqual(
    routes.map((route) => [route.id, route.offers]),
    [['qwen3:0.6b', { free: true, paid: false }]],
  );
});

void test('a paying buyer also lists paid-only models, and a name with a free and a paid row offers both', () => {
  const routes = catalogModelRoutes(
    [
      announced('qwen3', { variant: '0.6b' }),
      announced('qwen3', { variant: '0.6b', ...PAID }),
      announced('llama', PAID),
    ],
    512,
    true,
  );
  assert.deepEqual(
    routes.map((route) => [route.id, route.offers]),
    [
      ['llama', { free: false, paid: true }],
      ['qwen3:0.6b', { free: true, paid: true }],
    ],
  );
});
