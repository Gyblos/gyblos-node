import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PREVIEW_FUNDING } from '../../lab/tools/desktop-preview/constants';
import * as journey from '../../lab/tools/desktop-preview/paid-journey';
import { DEEPSEEK, LLAMA, MODELS } from './paid-journey-fixtures';

const RAISED = journey.JOURNEY_RAISED_PRICE;
const LOWERED = journey.JOURNEY_LOWERED_PRICE;

function parse(search: string) {
  return journey.journeyFromSearch(search, MODELS);
}
function routeOf(search: string) {
  const route = parse(search);
  assert.ok(route, search);
  return route;
}

void test('the journey has three screens, six chat steps and three balances', () => {
  assert.deepEqual(Object.values(journey.JOURNEY).sort(), [
    'chat',
    'pick',
    'topup',
  ]);
  assert.deepEqual(Object.values(journey.JOURNEY_STEP).sort(), [
    'answer',
    'kept',
    'lowered',
    'preparing',
    'raised',
    'sent',
  ]);
  assert.deepEqual(Object.values(journey.JOURNEY_BALANCE).sort(), [
    'empty',
    'low',
    'ready',
  ]);
});

void test('a price drop opens a lowered note with its own percent and never the raised dialog', () => {
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=lowered').step,
    journey.JOURNEY_STEP.LOWERED,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=lowered&model=' + LLAMA.id).step,
    journey.JOURNEY_STEP.ANSWER,
    'a model without a lower price has no note',
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=lowered&balance=empty').step,
    journey.JOURNEY_STEP.ANSWER,
    'an empty balance shows the top-up notice instead',
  );
  assert.equal(
    routeOf('?screen=chat&journey=pick&step=lowered').step,
    journey.JOURNEY_STEP.ANSWER,
    'the picker has no chat note',
  );
  assert.equal(
    journey.journeyChangePercent(DEEPSEEK.price.input, RAISED.input),
    43,
  );
  assert.equal(
    journey.journeyChangePercent(DEEPSEEK.price.output, RAISED.output),
    43,
  );
  assert.equal(
    journey.journeyChangePercent(DEEPSEEK.price.input, LOWERED.input),
    -20,
  );
  assert.equal(
    journey.journeyChangePercent(DEEPSEEK.price.output, LOWERED.output),
    -20,
  );
});

void test('journey routes parse the screen, step, balance and model they name', () => {
  assert.equal(parse('?screen=chat'), null);
  assert.equal(parse('?screen=payments&journey=topup'), null);
  assert.equal(parse('?screen=chat&journey=unknown'), null);
  assert.equal(parse('?screen=chat&journey=chat&step=unknown'), null);
  assert.equal(parse('?screen=chat&journey=chat&balance=unknown'), null);
  assert.equal(
    journey.journeyFromSearch('?screen=chat&journey=topup', []),
    null,
    'a catalog without a paid model has no journey',
  );
  assert.deepEqual(routeOf('?screen=chat&journey=topup'), {
    journey: journey.JOURNEY.TOPUP,
    step: journey.JOURNEY_STEP.ANSWER,
    balance: journey.JOURNEY_BALANCE.READY,
    model: DEEPSEEK,
  });
  assert.equal(
    routeOf('?screen=chat&journey=pick&balance=empty').balance,
    journey.JOURNEY_BALANCE.EMPTY,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&model=unknown').model,
    DEEPSEEK,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&model=' + LLAMA.id).model,
    LLAMA,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=raised').step,
    journey.JOURNEY_STEP.RAISED,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=raised&model=' + LLAMA.id).step,
    journey.JOURNEY_STEP.ANSWER,
    'a free model has no price-change listing',
  );
});

void test('a route survives its own query, so every link lands on the state it names', () => {
  const routes = [
    routeOf('?screen=chat&journey=pick&balance=empty&model=' + LLAMA.id),
    routeOf('?screen=chat&journey=chat&step=sent&balance=ready'),
    routeOf('?screen=chat&journey=chat&step=kept&balance=low'),
  ];
  for (const route of routes)
    assert.deepEqual(
      parse('?' + journey.journeyQuery(route).toString()),
      route,
    );
});

void test('a journey link keeps the other preview settings, such as theme and density', () => {
  const route = routeOf('?screen=chat&journey=pick');
  const query = journey.journeyQuery(
    route,
    new URLSearchParams('theme=light&density=compact&journey=chat'),
  );
  assert.equal(query.get('theme'), 'light');
  assert.equal(query.get('density'), 'compact');
  assert.equal(query.get('journey'), journey.JOURNEY.PICK);
});

void test('a top-up route always quotes a paid model, so a free model in the query falls back', () => {
  assert.equal(
    routeOf('?screen=chat&journey=topup&model=' + LLAMA.id).model,
    DEEPSEEK,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&model=' + LLAMA.id).model,
    LLAMA,
  );
});

void test('choosing another model keeps the empty balance and leaves the raised dialog behind', () => {
  const empty = routeOf('?screen=chat&journey=chat&balance=empty');
  const picker = journey.journeyPickRoute(empty);
  assert.equal(picker.journey, journey.JOURNEY.PICK);
  assert.equal(picker.balance, journey.JOURNEY_BALANCE.EMPTY);
  assert.equal(journey.journeyBalanceAtomic(picker.balance), 0);
  const raised = routeOf('?screen=chat&journey=chat&step=raised');
  assert.equal(
    journey.journeyPickRoute(raised).step,
    journey.JOURNEY_STEP.KEPT,
    'the question stays in the composer, so the dialog closes into a draft',
  );
});

void test('a question waiting in the composer or a sent answer survives the picker and a new model', () => {
  const kept = routeOf('?screen=chat&journey=chat&step=kept');
  const sent = routeOf('?screen=chat&journey=chat&step=sent');
  assert.equal(
    journey.journeyChatRoute(journey.journeyPickRoute(kept), LLAMA).step,
    journey.JOURNEY_STEP.KEPT,
  );
  assert.equal(
    journey.journeyChatRoute(journey.journeyPickRoute(sent), DEEPSEEK).step,
    journey.JOURNEY_STEP.SENT,
  );
});

void test('sending a kept question asks again only when the listing has a raised price; otherwise it is sent', () => {
  const kept = routeOf('?screen=chat&journey=chat&step=kept');
  assert.equal(
    journey.journeySubmitRoute(kept)?.step,
    journey.JOURNEY_STEP.RAISED,
  );
  const free = routeOf('?screen=chat&journey=chat&step=kept&model=' + LLAMA.id);
  assert.equal(
    journey.journeySubmitRoute(free)?.step,
    journey.JOURNEY_STEP.SENT,
  );
  const unraised = { ...kept, model: { ...DEEPSEEK, raisedPrice: null } };
  assert.equal(
    journey.journeySubmitRoute(unraised)?.step,
    journey.JOURNEY_STEP.SENT,
  );
  assert.equal(
    journey.journeySubmitRoute(routeOf('?screen=chat&journey=chat')),
    null,
  );
  assert.equal(
    journey.journeySubmitRoute(
      routeOf('?screen=chat&journey=chat&step=kept&balance=empty'),
    ),
    null,
    'an empty balance cannot ask for the raised price, so there is nothing to reopen',
  );
});

void test('the price now is the listed price, or the raised one after a sent answer', () => {
  assert.equal(
    journey.journeyPriceNow(routeOf('?screen=chat&journey=chat')),
    DEEPSEEK.price,
  );
  assert.equal(
    journey.journeyPriceNow(routeOf('?screen=chat&journey=chat&step=sent')),
    RAISED,
  );
  assert.equal(
    journey.journeyPriceNow(
      routeOf('?screen=chat&journey=chat&model=' + LLAMA.id),
    ),
    null,
  );
});

void test('a raised dialog needs a raised listing, a balance that is not empty and the chat journey; a sent answer stays for any model', () => {
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=raised&balance=empty').step,
    journey.JOURNEY_STEP.ANSWER,
  );
  assert.equal(
    routeOf('?screen=chat&journey=pick&step=raised').step,
    journey.JOURNEY_STEP.ANSWER,
    'the picker never opens the price dialog, so a raised step is not kept there',
  );
  assert.equal(
    routeOf('?screen=chat&journey=topup&step=raised').step,
    journey.JOURNEY_STEP.ANSWER,
  );
  assert.equal(
    routeOf('?screen=chat&journey=chat&step=sent&model=' + LLAMA.id).step,
    journey.JOURNEY_STEP.SENT,
  );
});

void test('free models stay sendable with an empty balance and paid models are blocked', () => {
  const empty = routeOf('?screen=chat&journey=chat&balance=empty');
  assert.equal(
    journey.journeyBlocked(journey.journeyChatRoute(empty, LLAMA)),
    false,
  );
  assert.equal(
    journey.journeyBlocked(journey.journeyChatRoute(empty, DEEPSEEK)),
    true,
  );
});

void test('the price-change dialog keeps the question: accepting sends it at the new price, closing keeps it as a draft', () => {
  const raised = routeOf('?screen=chat&journey=chat&step=raised');
  const accepted = journey.journeyAcceptRaisedRoute(raised);
  assert.equal(accepted.step, journey.JOURNEY_STEP.SENT);
  assert.equal(accepted.model, raised.model);
  assert.equal(journey.journeyPriceNow(accepted), RAISED);
  assert.equal(
    journey.journeyKeepDraftRoute(raised).step,
    journey.JOURNEY_STEP.KEPT,
  );
  assert.equal(journey.answerCostAtomic(RAISED), 400);
});

void test('one typical answer costs what its listed price per million tokens implies', () => {
  assert.equal(journey.answerCostAtomic(DEEPSEEK.price), 280);
  assert.equal(journey.journeyUsdcDetail(280), '0.0003 USDC');
  assert.equal(journey.journeyUsdcDetail(400), '0.0004 USDC');
});

void test('the top-up estimate rounds to two digits and reads as about N answers', () => {
  const listed = DEEPSEEK.price;
  assert.equal(journey.approximateAnswers(2_000_000, listed), 7_100);
  assert.equal(journey.approximateAnswers(5_000_000, listed), 18_000);
  assert.equal(journey.approximateAnswers(10_000_000, listed), 36_000);
  assert.equal(journey.approximateAnswers(2_000_000, RAISED), 5_000);
  assert.equal(journey.approximateAnswers(0, listed), 0);
  assert.equal(journey.formatApproximateAnswers(7_100), 'about 7,100 answers');
});

void test('the balances are ready from funding, low after one answer, and empty', () => {
  assert.equal(
    journey.journeyBalanceAtomic('ready'),
    PREVIEW_FUNDING.READY_ATOMIC,
  );
  assert.equal(journey.journeyBalanceAtomic('low'), 1_970_000);
  assert.equal(journey.journeyBalanceAtomic('empty'), 0);
});

void test('a question held while the channel opens is sent once the channel is ready, or asks again with a raised price', () => {
  const free = routeOf(
    `?screen=chat&journey=chat&step=preparing&model=${LLAMA.id}`,
  );
  const raised = routeOf(
    `?screen=chat&journey=chat&step=preparing&model=${DEEPSEEK.id}`,
  );
  assert.equal(
    journey.journeyReadyRoute(free)?.step,
    journey.JOURNEY_STEP.SENT,
  );
  assert.equal(
    journey.journeyReadyRoute(raised)?.step,
    journey.JOURNEY_STEP.RAISED,
  );
  assert.equal(
    journey.journeyReadyRoute(routeOf('?screen=chat&journey=chat&step=kept')),
    null,
  );
  assert.equal(
    journey.journeyReadyRoute(
      routeOf(
        `?screen=chat&journey=chat&step=preparing&balance=empty&model=${DEEPSEEK.id}`,
      ),
    )?.step,
    journey.JOURNEY_STEP.KEPT,
  );
  assert.equal(
    journey.journeyReadyRoute(
      routeOf(`?screen=chat&journey=topup&step=preparing&model=${DEEPSEEK.id}`),
    ),
    null,
  );
});

void test('leaving a journey keeps the other preview settings and lands on Billing', () => {
  const query = journey.journeyLeaveQuery(
    `?screen=chat&journey=chat&step=sent&balance=ready&model=${LLAMA.id}&theme=light`,
  );
  assert.deepEqual(Object.fromEntries(new URLSearchParams(query)), {
    screen: 'payments',
    theme: 'light',
  });
});
