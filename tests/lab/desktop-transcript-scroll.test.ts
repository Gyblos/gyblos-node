import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ScrollTraceEntry } from '../support/desktop-transcript-scroll-case';
import { normal, reduced } from '../support/desktop-transcript-scroll-runner';

function maxLateIncrease(
  trace: ScrollTraceEntry[],
  startedAt: number,
  boundary: number,
) {
  let largest = 0;
  const active = trace.filter((item) => item.at >= startedAt);
  for (let index = 1; index < active.length; index += 1) {
    const previous = active[index - 1]!;
    const current = active[index]!;
    if (previous.top >= boundary) {
      largest = Math.max(largest, current.top - previous.top);
    }
  }
  return largest;
}

void test('content-visible transcript turns keep focus rings inside paint containment without moving content', async () => {
  const { baseline } = await normal();
  assert.equal(baseline.user.focusVisible, true);
  assert.equal(baseline.answer.focusVisible, true);
  assert.ok(
    baseline.user.rightSlack >= 1.5,
    `user action right ring slack ${baseline.user.rightSlack}`,
  );
  assert.ok(
    baseline.answer.leftSlack >= 1.5,
    `answer action left ring slack ${baseline.answer.leftSlack}`,
  );
  assert.ok(
    baseline.answer.bottomSlack >= 1.5,
    `answer action bottom ring slack ${baseline.answer.bottomSlack}`,
  );
  assert.ok(
    baseline.answer.scrollerBottomSlack >= 1.5,
    `answer action scroller bottom slack ${baseline.answer.scrollerBottomSlack}`,
  );
  assert.ok(
    baseline.answer.scrollerLeftSlack >= 1.5,
    `answer action scroller left slack ${baseline.answer.scrollerLeftSlack}`,
  );
  assert.ok(
    baseline.user.scrollerRightSlack >= 1.5,
    `user action scroller right slack ${baseline.user.scrollerRightSlack}`,
  );
  assert.ok(
    Math.abs(baseline.user.userRightDelta) <= 0.5,
    `user right edge moved ${baseline.user.userRightDelta}`,
  );
  assert.ok(
    Math.abs(baseline.spacing.answerLeftDelta) <= 0.5,
    `answer left edge moved ${baseline.spacing.answerLeftDelta}`,
  );
  assert.ok(
    Math.abs(baseline.spacing.firstUserTopDelta) <= 0.5,
    `first user top edge moved ${baseline.spacing.firstUserTopDelta}`,
  );
  assert.ok(
    Math.abs(baseline.spacing.interTurnGap - 32) <= 0.5,
    `inter-turn gap ${baseline.spacing.interTurnGap}`,
  );
  assert.ok(
    Math.abs(baseline.spacing.lastAnswerBottomDelta) <= 0.5,
    `last answer bottom edge moved ${baseline.spacing.lastAnswerBottomDelta}`,
  );
});

void test('a smooth Latest jump continues smoothly through growing content without a terminal snap', async (t) => {
  const { smooth } = await normal();
  const first = smooth.samples.find((sample) => sample.elapsed === 60)!;
  const later = smooth.samples.find((sample) => sample.elapsed === 150)!;
  const lateIncrease = maxLateIncrease(
    smooth.trace,
    smooth.start.startedAt,
    smooth.preparation.preGrowthBottom - 1000,
  );
  t.diagnostic(
    `smooth pre=${smooth.preparation.preGrowthBottom}, samples=${smooth.samples.map((sample) => `${sample.elapsed}:${sample.top}/${sample.bottom}`).join(' ')}, final ${smooth.final.top}/${smooth.final.bottom}, late increase ${lateIncrease}, trace ${smooth.trace.length}`,
  );
  assert.ok(
    first.top > 0 || later.top > 0,
    `smooth jump did not start: ${JSON.stringify(smooth.trace)}`,
  );
  assert.ok(
    first.top < smooth.final.bottom - 100,
    `60 ms sample reached bottom ${first.top} of ${smooth.final.bottom}`,
  );
  assert.ok(
    later.top < smooth.final.bottom - 100,
    `150 ms sample reached bottom ${later.top} of ${smooth.final.bottom}`,
  );
  assert.ok(
    lateIncrease <= 1000,
    `terminal instant correction ${lateIncrease}px`,
  );
  assert.ok(
    Math.abs(smooth.final.top - smooth.final.bottom) <= 1,
    `final top ${smooth.final.top}, bottom ${smooth.final.bottom}`,
  );
});

void test('repeated upward wheel input interrupts a smooth Latest jump and is not overrun', async () => {
  const { wheel } = await normal();
  assert.ok(
    wheel.initial.bottom - wheel.initial.top > 1000,
    `wheel input did not start during the jump ${wheel.initial.top}/${wheel.initial.bottom}`,
  );
  const upward = wheel.moves.filter((move) => move.after < move.before - 100);
  assert.ok(
    upward.length >= 3,
    `only ${upward.length} upward wheel movements: ${JSON.stringify(wheel.moves)}`,
  );
  assert.ok(
    wheel.final.bottom - wheel.final.top > 1000,
    `wheel interruption returned near bottom ${wheel.final.top}/${wheel.final.bottom}`,
  );
});

void test('keyboard PageUp interrupts a smooth Latest jump without a later yank to bottom', async () => {
  const { keyboard } = await normal();
  assert.ok(
    keyboard.initial.bottom - keyboard.initial.top > 1000,
    `PageUp did not start during the jump ${keyboard.initial.top}/${keyboard.initial.bottom}`,
  );
  assert.ok(
    keyboard.after.top < keyboard.before.top - 100,
    `PageUp did not move upward: before ${keyboard.before.top}, after ${keyboard.after.top}`,
  );
  assert.ok(
    keyboard.final.bottom - keyboard.final.top > 500,
    `PageUp was yanked back to bottom ${keyboard.final.top}/${keyboard.final.bottom}`,
  );
});

void test('direct upward scrollbar-like scrolling interrupts a smooth Latest jump without a later yank', async () => {
  const { direct } = await normal();
  assert.ok(
    direct.initial.bottom - direct.initial.top > 1000,
    `direct scrolling did not start during the jump ${direct.initial.top}/${direct.initial.bottom}`,
  );
  assert.ok(
    direct.after.top < direct.before.top - 100,
    `direct scrolling did not move upward: before ${direct.before.top}, after ${direct.after.top}`,
  );
  assert.ok(
    direct.final.bottom - direct.final.top > 500,
    `direct scrolling was yanked back to bottom ${direct.final.top}/${direct.final.bottom}`,
  );
});

void test('hiding and returning during a smooth Latest jump cannot strand resize correction', async () => {
  const { hide } = await normal();
  assert.ok(
    hide.initial.bottom - hide.initial.top > 1000,
    `hiding did not start during the jump ${hide.initial.top}/${hide.initial.bottom}`,
  );
  assert.equal(hide.hidden.hidden, true);
  assert.equal(hide.shown.hidden, false);
  assert.ok(
    Math.abs(hide.final.top - hide.final.bottom) <= 1,
    `after returning and growing, top ${hide.final.top}, bottom ${hide.final.bottom}`,
  );
});

void test('old offscreen turns do not entrance-animate when first revealed in normal motion', async () => {
  const { baseline } = await normal();
  assert.equal(baseline.animation.answerName, 'message-arrive');
  assert.equal(baseline.animation.answerDelay, '0.06s');
  assert.ok(
    baseline.initialLastAnimations > 0,
    'the initially visible latest turn did not animate',
  );
  assert.equal(baseline.turn20AfterReveal, 0);
});

void test('a reduced-motion Latest jump stays instant and entrance animation is disabled', async () => {
  const result = await reduced();
  assert.equal(result.animation.answerName, 'none');
  assert.equal(result.animation.userName, 'none');
  assert.equal(result.cascadeAnimation.answerName, 'none');
  assert.equal(result.cascadeAnimation.userName, 'none');
  const { before, after } = result.start;
  assert.ok(
    before.bottom - before.top > 1000,
    `reduced-motion jump did not start away from the bottom ${before.top}/${before.bottom}`,
  );
  assert.ok(
    Math.abs(after.top - after.bottom) <= 1,
    `reduced-motion jump landed at ${after.top}, bottom ${after.bottom}`,
  );
  assert.ok(
    Math.abs(result.corrected.top - result.corrected.bottom) <= 1,
    `corrected reduced-motion top ${result.corrected.top}, bottom ${result.corrected.bottom}`,
  );
  assert.ok(
    Math.abs(result.final.top - result.final.bottom) <= 1,
    `final reduced-motion top ${result.final.top}, bottom ${result.final.bottom}`,
  );
});
