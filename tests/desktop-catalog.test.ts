// Exercises complete UI catalog and context navigation with synthetic local data only.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MAIN_NAV,
  matchesCatalog,
  MODEL_FILTER,
  MODELS,
  UI_VIEW,
} from '@gyblos/desktop/catalog-state';
import {
  authorizeDemo,
  DEMO_ACCOUNT,
  DEMO_AUTH,
} from '@gyblos/desktop/demo-account';
import { chatModelFamily } from '@gyblos/desktop/model-mark';
import { TOOLS } from '@gyblos/desktop/tools';
import { MODEL_CATEGORIES } from '@gyblos/protocol/constants';

void test('desktop full catalog exposes all five model families with a lab mark', () => {
  assert.equal(MODELS.length, 5);
  assert.equal(new Set(MODELS.map((item) => item.id)).size, 5);
  for (const item of MODELS) assert.notEqual(chatModelFamily(item), null);
});
void test('desktop catalog searches model and family without case or outer whitespace', () => {
  assert.deepEqual(
    MODELS.filter((item) => matchesCatalog(item, ' OPENAI ', MODEL_FILTER.ALL)),
    [MODELS[1]],
  );
});
void test('desktop catalog free filter excludes paid illustrative offers', () => {
  assert.deepEqual(
    MODELS.filter((item) => matchesCatalog(item, '', MODEL_FILTER.FREE)),
    MODELS.slice(0, 2),
  );
});
void test('desktop catalog category and search combine rather than override each other', () => {
  assert.equal(
    MODELS.filter((item) =>
      matchesCatalog(item, 'deepseek', {
        ...MODEL_FILTER.ALL,
        categories: ['coding'],
      }),
    ).length,
    1,
  );
  assert.equal(
    MODELS.filter((item) =>
      matchesCatalog(item, 'deepseek', {
        ...MODEL_FILTER.ALL,
        categories: ['reasoning'],
      }),
    ).length,
    0,
  );
});
void test('desktop buyer navigation has one stable destination per task', () => {
  assert.deepEqual(
    MAIN_NAV.map((item) => [item.name, item.label]),
    [
      [UI_VIEW.CHAT, 'Chat'],
      [UI_VIEW.MODELS, 'Models'],
      [UI_VIEW.TOOLS, 'Plugins'],
      [UI_VIEW.CONNECT, 'API keys'],
      [UI_VIEW.ACTIVITY, 'Usage'],
      [UI_VIEW.PAYMENTS, 'Billing'],
    ],
  );
});
void test('desktop plugins list Context.dev as web data, not yet available', () => {
  assert.deepEqual(
    TOOLS.map((tool) => [tool.id, tool.capability]),
    [
      ['exa', 'Search'],
      ['firecrawl', 'Read pages'],
      ['tinyfish', 'Browse'],
      ['contextdev', 'Web data'],
    ],
  );
  assert.equal(
    TOOLS.find((tool) => tool.id === 'contextdev')?.docs,
    'https://www.context.dev/',
  );
});
void test('desktop demo free request succeeds with no credits and a zero limit', () => {
  assert.equal(
    authorizeDemo({ credits: 0, spent: 0, budget: 0 }, true, true).status,
    DEMO_AUTH.APPROVED,
  );
});
void test('desktop demo paid request cannot consume missing credits', () => {
  const account = { credits: 0, spent: 0, budget: 2 };
  assert.deepEqual(authorizeDemo(account, false, true), {
    status: DEMO_AUTH.BALANCE,
    ...account,
  });
});
void test('desktop demo account refuses over-limit and offline requests without mutation', () => {
  const account = { credits: 10, spent: 2, budget: 2 };
  assert.deepEqual(authorizeDemo(account, false, true), {
    status: DEMO_AUTH.LIMIT,
    ...account,
  });
  assert.deepEqual(authorizeDemo(account, true, false), {
    status: DEMO_AUTH.OFFLINE,
    ...account,
  });
});
void test('desktop demo request increments illustrative usage by its fixed simulation cost', () => {
  const result = authorizeDemo(
    { credits: 10, spent: 0, budget: 2 },
    false,
    true,
  );
  assert.equal(result.status, DEMO_AUTH.APPROVED);
  assert.equal(result.spent, DEMO_ACCOUNT.REQUEST_COST);
  assert.equal(result.credits, 10 - DEMO_ACCOUNT.REQUEST_COST);
});

void test('desktop free demo requests bypass a limit reduced below prior spending', () => {
  const account = { credits: 0, spent: 1, budget: 0 };
  assert.deepEqual(authorizeDemo(account, true, true), {
    status: DEMO_AUTH.APPROVED,
    ...account,
  });
});
void test('desktop demo accepts the exact daily limit before refusing the next charge', () => {
  let account = { credits: 1, spent: 0, budget: 0.01 };
  for (let index = 0; index < 10; index += 1) {
    const result = authorizeDemo(account, false, true);
    assert.equal(result.status, DEMO_AUTH.APPROVED);
    account = {
      credits: result.credits,
      spent: result.spent,
      budget: result.budget,
    };
  }
  assert.equal(account.spent, account.budget);
  assert.equal(account.credits, 0.99);
  assert.deepEqual(authorizeDemo(account, false, true), {
    status: DEMO_AUTH.LIMIT,
    ...account,
  });
});

void test('desktop matches every protocol category, with price independent of tags', () => {
  for (const category of MODEL_CATEGORIES) {
    const offer = { ...MODELS[0], categories: [category] };
    assert.ok(
      matchesCatalog(offer, '', { categories: [category], freeOnly: false }),
    );
    assert.ok(
      !matchesCatalog({ ...offer, categories: [] }, '', {
        categories: [category],
        freeOnly: false,
      }),
    );
  }
  const request = {
    categories: ['agentic', 'coding'],
    freeOnly: true,
  } as const;
  const model = { ...MODELS[0], categories: request.categories };
  assert.ok(matchesCatalog(model, 'qwen', request));
  assert.ok(!matchesCatalog({ ...model, free: false }, '', request));
  assert.ok(!matchesCatalog({ ...model, categories: ['coding'] }, '', request));
  assert.ok(matchesCatalog({ ...model, categories: [] }, '', MODEL_FILTER.ALL));
});
