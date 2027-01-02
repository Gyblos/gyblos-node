import assert from 'node:assert/strict';

import { record } from '@gyblos/gateway/contract';

import type { BrowserActor } from './gateway-browser-fixture';
import { api, type startWorker } from './gateway-workerd-runtime';
import { reconcileCredits, type Charge } from './managed-channel-invoice';

type Edge = Awaited<ReturnType<typeof startWorker>>['edge'];

export async function stageKey(page: BrowserActor, edge: Edge, id: number) {
  await page.click('Continue with GitHub');
  const before = await page.refresh();
  assert.ok(before.workspace === String(id));
  assert.equal(before.creditsEnabled, true);
  assert.equal(before.promotions, undefined);
  assert.equal(page.seen.authorizations, 1);
  assert.ok(Array.isArray(before.recent) && !before.recent.length);
  await page.view('keys');
  await page.click('Create API key');
  const name = 'Cache rehearsal';
  await page.input('#key-name', name);
  await page.input('#key-limit', '10');
  await page.target(
    'credit access disabled by default',
    `(()=>{
    const box = document.querySelector('#credit-access');
    if (box?.checked !== false) return false;
    document.querySelector('label[for="credit-access"]').click();
    return true;
  })()`,
  );
  await page.target(
    'managed permissions only',
    `document.querySelector('#credit-access')?.checked === true && document.querySelector('#external-access')?.checked === false`,
  );
  await page.click('Create key');
  await page.target(
    'one-time key display',
    "!!document.querySelector('.secret code')",
  );
  const key = page.seen.key;
  assert.ok(key);
  await page.click('Done');
  const { keys } = await page.refresh();
  assert.ok(Array.isArray(keys) && keys.length === 1);
  const [policy] = keys.filter(record);
  assert.ok(policy?.id === key.keyId);
  assert.equal(policy.daily, 10);
  assert.ok(policy.managed && !policy.external && !policy.revoked);
  const headers = {
    authorization: 'Bearer ' + key.secret,
    'content-type': 'application/json',
  };
  const models = () => edge.dispatchFetch(api + 'models', { headers });
  async function revoke() {
    await page.view('keys');
    await page.click('Revoke ' + name);
    await page.click('Revoke key');
    await page.target(
      'revoked key',
      `!document.querySelector('[aria-label="Revoke Cache rehearsal"]') && !document.querySelector('[role="alertdialog"]')`,
    );
    assert.equal(page.seen.revoked, true);
    const denied = await models();
    assert.equal(denied.status, 401);
    await denied.body?.cancel();
  }
  return { keyId: key.keyId, headers, models, revoke };
}

export async function checkBalance(
  page: BrowserActor,
  initial: number,
  charges: Charge[],
) {
  const workspace = page.seen.summary?.workspace;
  assert.ok(typeof workspace === 'string' && /^[1-9][0-9]*$/.test(workspace));
  const credits = await page.run(
    `fetch('/api/console/credits',{headers:{'x-gyblos-console':'1','x-gyblos-workspace':${JSON.stringify(workspace)}}}).then(r=>r.ok?r.json():null)`,
  );
  assert.ok(record(credits));
  reconcileCredits(credits, initial, charges);
}

function checkMetrics(
  report: Record<string, unknown> | undefined,
  charges: Charge[],
) {
  assert.ok(report);
  const reported = charges.filter(
    (line) => line.counts.cachedInputTokens !== undefined,
  );
  assert.equal(report.success, charges.length);
  assert.equal(
    report.input,
    charges.reduce((total, line) => total + line.counts.input, 0),
  );
  assert.equal(
    report.output,
    charges.reduce((total, line) => total + line.counts.output, 0),
  );
  assert.equal(report.cacheReportedRequests, reported.length);
  assert.equal(
    report.cacheReportedInputTokens,
    reported.reduce((total, line) => total + line.counts.input, 0),
  );
  assert.equal(
    report.cachedInputTokens,
    reported.reduce(
      (total, line) => total + (line.counts.cachedInputTokens ?? 0),
      0,
    ),
  );
}

export async function checkActivity(
  page: BrowserActor,
  keyId: string,
  charges: Charge[],
  sellers: { price: { alias: string }; lines: Charge[] }[],
) {
  const { recent, byKey, byModel } = await page.refresh();
  assert.ok(
    Array.isArray(recent) && Array.isArray(byKey) && Array.isArray(byModel),
  );
  const successes = recent.filter(record).filter((row) => row.status === 'ok');
  assert.equal(successes.length, charges.length);
  checkMetrics(
    byKey.filter(record).find((row) => row.keyId === keyId),
    charges,
  );
  assert.equal(byModel.length, sellers.length);
  for (const { price, lines } of sellers) {
    checkMetrics(
      byModel
        .filter(record)
        .find((row) => row.provider === 'managed' && row.model === price.alias),
      lines,
    );
    for (const { id } of lines) {
      const event = successes.find((row) => row.id === id);
      assert.equal(event?.provider, 'managed');
      assert.equal(event.model, price.alias);
    }
  }
  await page.view('activity');
  for (const { id, counts, cost } of charges) {
    const rows = successes.filter(
      (row) =>
        row.id === id && row.keyId === keyId && row.funding === 'credits',
    );
    assert.equal(rows.length, 1);
    await page.target(
      'matched Activity row',
      `(()=>{
      const actions=[...document.querySelectorAll('[aria-label^="View request "]')].filter(e=>e.getAttribute('aria-label').slice(13)===${JSON.stringify(id)});
      if (actions.length!==1)return false;
      actions[0].click();
      return true;
    })()`,
    );
    const sheet = 'document.querySelector("[role=dialog]")';
    await page.target(
      'Activity detail',
      `${sheet}?.querySelector('dt') != null`,
    );
    const details = await page.run(
      `Object.fromEntries([...${sheet}.querySelectorAll('dt')].map(el=>[el.innerText,el.nextElementSibling.innerText]))`,
    );
    assert.ok(record(details));
    assert.ok(details['Request ID'] === id);
    assert.equal(details.Model, rows[0]!.model);
    assert.equal(details['Input tokens'], String(counts.input));
    assert.equal(details['Output tokens'], String(counts.output));
    assert.equal(
      details['Cached input tokens'],
      String(counts.cachedInputTokens ?? '—'),
    );
    assert.equal(
      details['Credit charge'],
      '$' + (cost / 1000000).toFixed(6).replace(/0+$/, '').padEnd(4, '0'),
    );
    await page.run(`${sheet}.querySelector('[data-slot=sheet-close]').click()`);
    await page.target('closed detail', `!${sheet}`);
  }
}
