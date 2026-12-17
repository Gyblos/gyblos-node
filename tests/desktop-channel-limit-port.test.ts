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

void test('the limit notice opens only when the user set a continue limit and it blocks the next channel', async () => {
  const notice = await read('apps/desktop/src/ui/ChannelLimitNotice.tsx');
  assert.match(
    notice,
    /limitAtomic &&\s*heldAtomic !== null &&\s*channelLimitView\(/,
  );
  assert.match(notice, /\.missingAtomic !== '0'/);
  const dialog = await read('apps/desktop/src/ui/PaidSellerDialog.tsx');
  assert.match(dialog, /<LimitStep\s+buyer=\{props\.buyer\}/);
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
    /opening: list \? hasOpeningChannel\(list\.channels\) : false/,
  );
});

void test('Check again and the opening notice only read state; they never start a deposit or change a journal', async () => {
  const dialog = await read('apps/desktop/src/ui/PaidSellerDialog.tsx');
  assert.match(
    dialog,
    /check=\{\(\) => void Promise\.all\(\[refresh\(\), pool\.refresh\(\)\]\)\}/,
  );
  const notice = await read('apps/desktop/src/ui/ChannelLimitNotice.tsx');
  const opening = notice.slice(
    notice.indexOf('export function ChannelOpeningNotice'),
    notice.indexOf('function MinimumDepositNotice'),
  );
  assert.doesNotMatch(opening, /buyer\.run|X402_ACTION|CONFIGURE|setting/);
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
  const chat = await read('apps/desktop/src/ui/Chat.tsx');
  assert.match(chat, /held=\{openChannels\.heldAtomic\}/);
  const composer = await read('apps/desktop/src/ui/ComposerFunding.tsx');
  assert.doesNotMatch(composer, /reduce\(|BigInt\(/);
});

void test('the composer shows no network label and no chat-limit-unavailable text', async () => {
  const composer = await read('apps/desktop/src/ui/ComposerFunding.tsx');
  assert.doesNotMatch(composer, /networkLabel|Chat limit unavailable/);
  assert.doesNotMatch(composer, /\bdata-network\b/);
});
