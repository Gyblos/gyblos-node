import assert from 'node:assert/strict';
import test from 'node:test';

import {
  countFigure,
  figureLabel,
  latencyFigure,
  rateFigure,
  sidesFigure,
  speedFigure,
  uptimeFill,
  usdcFigure,
} from '@gyblos/explorer/figures';

const label = (figure: Parameters<typeof figureLabel>[0]) =>
  figureLabel(figure);

void test('figures say the bound the histogram gives', () => {
  assert.equal(label(latencyFigure(500)), '< 500 ms');
  assert.equal(label(latencyFigure(2_000)), '< 2 s');
  assert.equal(label(latencyFigure('above')), '≥ 60 s');
  assert.equal(latencyFigure(null), null);
  assert.equal(label(speedFigure(20)), '≥ 20');
  assert.equal(label(speedFigure(0)), '< 1');
  assert.equal(speedFigure(null), null);
});

void test('a rate below complete never reads 100%', () => {
  assert.equal(label(rateFigure(1)), '100%');
  assert.equal(label(rateFigure(0.99996)), '99.9%');
  assert.equal(label(rateFigure(0.5)), '50%');
  assert.equal(rateFigure(null), null);
});

void test('amounts and counts are exact', () => {
  assert.equal(label(usdcFigure(1_721n)), '$0.001721');
  assert.equal(label(usdcFigure(0n)), '$0');
  assert.equal(label(countFigure(5_215)), '5,215');
  assert.equal(countFigure(null), null);
});

void test('equal paid and free figures are shown once, requests always apart', () => {
  assert.deepEqual(sidesFigure(latencyFigure(500), latencyFigure(500)), {
    single: latencyFigure(500),
  });
  assert.deepEqual(sidesFigure(latencyFigure(500), latencyFigure(100)), {
    paid: latencyFigure(500),
    free: latencyFigure(100),
  });
  assert.deepEqual(sidesFigure(countFigure(2), countFigure(2), true), {
    paid: countFigure(2),
    free: countFigure(2),
  });
  assert.equal(sidesFigure(null, null), null);
});

void test('the uptime meter fills seven segments in proportion', () => {
  assert.deepEqual(uptimeFill(1), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(uptimeFill(0), [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(uptimeFill(0.5), [1, 1, 1, 0.5, 0, 0, 0]);
});
