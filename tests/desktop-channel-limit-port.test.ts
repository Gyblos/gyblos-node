import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path: string) => readFile(path, 'utf8');

void test('the limit notice raises only from the explicit submit click, never on mount', async () => {
  const notice = await read('apps/desktop/src/ui/ChannelLimitNotice.tsx');
  assert.doesNotMatch(notice, /useEffect/);
  assert.match(
    notice,
    /onSubmit=\{\(event\) => \{[\s\S]*raise\(String\(parsed\)\)/,
  );
  assert.doesNotMatch(notice, /maxAtomic/);
});

void test('a raised limit is saved as the continue budget and never as the per-response maximum', async () => {
  const notice = await read('apps/desktop/src/ui/ChannelLimitNotice.tsx');
  assert.match(
    notice,
    /action: X402_ACTION\.CONFIGURE_WHEN_EXHAUSTED,[\s\S]*setting: \{ mode: CHANNEL_WHEN_EXHAUSTED\.CONTINUE, budgetAtomic \}/,
  );
  const raise = notice.slice(
    notice.indexOf('async function raise('),
    notice.indexOf('return (', notice.indexOf('async function raise(')),
  );
  assert.doesNotMatch(raise, /maxAtomic|CONFIGURE_PAID/);
  assert.match(raise, /confirm\(policyId\)/);
});

void test('the limit notice opens only when the pool refuses for a limit the user set, using the pool committed amount', async () => {
  const notice = await read('apps/desktop/src/ui/ChannelLimitNotice.tsx');
  assert.match(notice, /refusal: funding\?\.poolRefusal,/);
  assert.match(
    notice,
    /const committedAtomic = funding\?\.poolCommittedAtomic;/,
  );
  assert.match(
    notice,
    /notice === POOL_NOTICE\.LIMIT && limitAtomic && committedAtomic/,
  );
  assert.doesNotMatch(notice, /MinimumDepositNotice|heldAtomic/);
  const dialog = await read('apps/desktop/src/ui/PaidSellerDialog.tsx');
  assert.match(dialog, /<PoolNoticeStep\s+props=\{props\}/);
});

void test('the opening notice is driven by the pool state, not the limit flag', async () => {
  const dialog = await read('apps/desktop/src/ui/PaidSellerDialog.tsx');
  assert.match(dialog, /opening: pool\.opening,/);
  assert.match(
    dialog,
    /if \(step === PAID_PICK_STEP\.OPENING \|\| step === PAID_PICK_STEP\.LIMIT\)/,
  );
  const hook = await read('apps/desktop/src/ui/useOpenChannels.ts');
  assert.match(
    hook,
    /const opening = list \? hasOpeningChannel\(list\.channels\) : false;/,
  );
});

void test('Check again and the opening notice only read state; they never start a deposit or change a journal', async () => {
  const notice = await read('apps/desktop/src/ui/ChannelLimitNotice.tsx');
  assert.match(
    notice,
    /check=\{\(\) => void Promise\.all\(\[refresh\(\), pool\.refresh\(\)\]\)\}/,
  );
  const waiting = notice.slice(
    notice.indexOf('function ChannelWaitNotice'),
    notice.indexOf('function SellerChannelNotice'),
  );
  assert.doesNotMatch(waiting, /buyer\.run|X402_ACTION|CONFIGURE|setting/);
});

void test('the composer and the limit notice read the same open-channel amount from one calculation', async () => {
  const rows = await read('apps/desktop/src/ui/channel-rows.ts');
  assert.match(rows, /export function openChannelsAtomic\(/);
  assert.match(
    rows,
    /held: usdcDigits\(String\(openChannelsAtomic\(rows\)\)\)/,
  );
  const hook = await read('apps/desktop/src/ui/useOpenChannels.ts');
  assert.match(
    hook,
    /heldAtomic: list \? String\(openChannelsAtomic\(list\.channels\)\) : null/,
  );
  const chat = await read('apps/desktop/src/ui/useChatFunding.ts');
  assert.match(chat, /held: openChannels\.heldAtomic,/);
  const composer = await read('apps/desktop/src/ui/ComposerFunding.tsx');
  assert.doesNotMatch(composer, /reduce\(|BigInt\(/);
});

void test('the composer shows no network label and no chat-limit-unavailable text', async () => {
  const composer = await read('apps/desktop/src/ui/ComposerFunding.tsx');
  assert.doesNotMatch(composer, /networkLabel|Chat limit unavailable/);
  assert.doesNotMatch(composer, /\bdata-network\b/);
});
