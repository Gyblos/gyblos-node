import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  ADR_INDEX,
  adrEntries,
  adrEntry,
  adrIndexIssues,
  adrSources,
  renderAdrIndex,
} from './adr-index';

const ROOT = join(import.meta.dirname, '..');

const RECORD = [
  '# ADR 0007: Exit startup refusals as failures',
  '',
  '- Status: Accepted',
  '- Date: 2026-12-09',
  '- Owners: Gyblos maintainers',
  '',
  '## Context',
  '',
  'Supervision reads the exit status.',
  '',
  '## Decision',
  '',
  'Pin `v1.2.3` and exit nonzero on refusal. The daemon must not stay alive,',
  'see `docs/decisions.md` for the rest.',
  '',
  '## Consequences',
  '',
  'Supervision sees the failure.',
  '',
].join('\n');

async function fixture(sources: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-adr-'));
  await mkdir(join(root, 'docs/adr'), { recursive: true });
  for (const [file, document] of Object.entries(sources))
    await writeFile(join(root, 'docs/adr', file), document);
  return root;
}

function columns(row: string): number {
  let total = 1;
  let backslashes = 0;
  for (const character of row) {
    if (character === '\\') {
      backslashes += 1;
      continue;
    }
    if (character === '|' && backslashes % 2 === 0) total += 1;
    backslashes = 0;
  }
  return total;
}

async function withFixture(
  sources: Record<string, string>,
  body: (root: string) => Promise<void>,
): Promise<void> {
  const root = await fixture(sources);
  try {
    await body(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void test('adr index: the repository index matches the ADR files', async () => {
  assert.deepEqual(await adrIndexIssues(ROOT), []);
});

void test('adr index: a record carries its number, title, status and first decision sentence', () => {
  const entry = adrEntry('0007-startup-refusal-exit.md', RECORD);
  assert.deepEqual(entry, {
    number: '0007',
    title: 'Exit startup refusals as failures',
    status: 'Accepted',
    decision: 'Pin `v1.2.3` and exit nonzero on refusal.',
    file: '0007-startup-refusal-exit.md',
  });
});

void test('adr index: a decision written as a list keeps its first item and the status keeps only its label', () => {
  const listed = RECORD.replace(
    'Pin `v1.2.3` and exit nonzero on refusal. The daemon must not stay alive,',
    '- A startup refusal is written as one line. The daemon',
  ).replace(
    '- Status: Accepted',
    '- Status: Proposed; founder approval is required',
  );
  const entry = adrEntry('0007-startup-refusal-exit.md', listed);
  assert.equal(entry.status, 'Proposed');
  assert.equal(entry.decision, 'A startup refusal is written as one line.');
  const superseded = RECORD.replace(
    '- Status: Accepted',
    '- Status: Superseded by [ADR 0008](0008-desktop-in-app-updates.md)',
  );
  assert.equal(
    adrEntry('0007-startup-refusal-exit.md', superseded).status,
    'Superseded by 0008',
  );
});

void test('adr index: a title or an added record changes the rendered index', async () => {
  const single = adrEntries([
    { file: '0007-startup-refusal-exit.md', document: RECORD },
  ]);
  const base = await renderAdrIndex(single);
  assert.match(
    base,
    /^\| \[0007\]\(0007-startup-refusal-exit\.md\) \| Exit startup refusals as failures \| Accepted \| Pin/m,
  );
  const renamed = adrEntries([
    {
      file: '0007-startup-refusal-exit.md',
      document: RECORD.replace(
        '# ADR 0007: Exit startup refusals as failures',
        '# ADR 0007: Exit refusals as failed starts',
      ),
    },
  ]);
  assert.notEqual(await renderAdrIndex(renamed), base);
  const added = adrEntries([
    { file: '0007-startup-refusal-exit.md', document: RECORD },
    {
      file: '0008-desktop-in-app-updates.md',
      document: RECORD.replaceAll('0007', '0008').replace(
        'Exit startup refusals as failures',
        'Install desktop updates in place',
      ),
    },
  ]);
  const two = await renderAdrIndex(added);
  assert.notEqual(two, base);
  assert.match(two, /\| \[0007\]/);
  assert.match(two, /\| \[0008\]/);
});

void test('adr index: a malformed record fails loudly with its file name', () => {
  assert.throws(
    () =>
      adrEntry(
        '0007-startup-refusal-exit.md',
        RECORD.replace('# ADR 0007: ', ''),
      ),
    /docs\/adr\/0007-startup-refusal-exit\.md: the first line must be "# ADR NNNN: Title"/,
  );
  assert.throws(
    () => adrEntry('0008-startup-refusal-exit.md', RECORD),
    /0008-startup-refusal-exit\.md: the heading numbers ADR 0007/,
  );
  assert.throws(
    () =>
      adrEntry(
        '0007-startup-refusal-exit.md',
        RECORD.replace('- Status: Accepted\n', ''),
      ),
    /add a "- Status: \.\.\." field/,
  );
  assert.throws(
    () =>
      adrEntry(
        '0007-startup-refusal-exit.md',
        RECORD.replace('## Decision', '## Choice'),
      ),
    /add a "## Decision" section/,
  );
  assert.throws(
    () =>
      adrEntries([
        { file: '0007-startup-refusal-exit.md', document: RECORD },
        { file: '0007-startup-refusal-exit.md', document: RECORD },
      ]),
    /ADR 0007 appears in 0007-startup-refusal-exit\.md/,
  );
});

void test('adr index: a stale or missing index names the file and the regeneration command', async () => {
  await withFixture(
    { '0007-startup-refusal-exit.md': RECORD },
    async (root) => {
      assert.deepEqual(await adrIndexIssues(root), [
        `${ADR_INDEX}: missing; run pnpm adr:write to generate it.`,
      ]);
      await writeFile(
        join(root, ADR_INDEX),
        '# Architecture decision records\n',
      );
      assert.deepEqual(await adrIndexIssues(root), [
        `${ADR_INDEX}: the index is stale against 1 ADR file; run pnpm adr:write to regenerate it.`,
      ]);
      const generated = await renderAdrIndex(
        adrEntries(await adrSources(root)),
      );
      await writeFile(join(root, ADR_INDEX), generated);
      assert.deepEqual(await adrIndexIssues(root), []);
      await writeFile(
        join(root, 'docs/adr/0008-desktop-in-app-updates.md'),
        RECORD.replaceAll('0007', '0008'),
      );
      assert.deepEqual(await adrIndexIssues(root), [
        `${ADR_INDEX}: the index is stale against 2 ADR files; run pnpm adr:write to regenerate it.`,
      ]);
      assert.ok(
        (await readFile(join(root, ADR_INDEX), 'utf8')).includes('[0007]'),
      );
    },
  );
});

void test('adr index: a table cell escapes backslashes before pipes', async () => {
  const entries = adrEntries([
    {
      file: '0007-startup-refusal-exit.md',
      document: RECORD.replace(
        '# ADR 0007: Exit startup refusals as failures',
        '# ADR 0007: A backslash \\| and a pipe | in the title',
      ),
    },
  ]);
  const rendered = await renderAdrIndex(entries);
  const row =
    rendered.split('\n').find((line) => line.startsWith('| [0007]')) ?? '';
  assert.ok(
    row.includes(String.raw`A backslash \\\| and a pipe \| in the title`),
  );
  assert.equal(columns(row), 6);
});

void test('adr index: a linked record fails instead of being read through the link', async () => {
  await withFixture(
    { '0007-startup-refusal-exit.md': RECORD },
    async (root) => {
      await symlink('/etc/hostname', join(root, 'docs/adr/0008-linked.md'));
      await assert.rejects(
        adrSources(root),
        /docs\/adr\/0008-linked\.md: must be a regular file, not a link or a directory\./,
      );
    },
  );
});

void test('adr index: a Markdown file that is not an ADR fails instead of vanishing from the index', async () => {
  await withFixture(
    {
      '0007-startup-refusal-exit.md': RECORD,
      '0008-Wrong-Case.md': RECORD.replaceAll('0007', '0008'),
    },
    async (root) => {
      await assert.rejects(
        adrSources(root).then((sources) => adrEntries(sources)),
        /docs\/adr\/0008-Wrong-Case\.md: not an ADR file name; use NNNN-lowercase-title\.md\./,
      );
    },
  );
});

void test('adr index: a fenced template does not become the indexed record', () => {
  const document = [
    '# ADR 0010: Record decisions beside the index',
    '',
    '- Status: Accepted',
    '',
    '## Context',
    '',
    'A new record looks like this:',
    '',
    '````markdown',
    '# ADR NNNN: Title',
    '',
    '- Status: Proposed',
    '',
    '## Decision',
    '',
    'Describe the decision in one sentence.',
    '````',
    '',
    '## Decision',
    '',
    'Every non-obvious decision gets a record beside this index.',
    '',
  ].join('\n');
  const entry = adrEntry('0010-record-decisions.md', document);
  assert.equal(entry.status, 'Accepted');
  assert.equal(
    entry.decision,
    'Every non-obvious decision gets a record beside this index.',
  );
});

void test('adr index: a Decision that opens with a heading, a table or a quote indexes its prose', () => {
  const document = RECORD.replace(
    'Pin `v1.2.3` and exit nonzero on refusal. The daemon must not stay alive,\nsee `docs/decisions.md` for the rest.',
    '### Scope\n\n| Field | Value |\n| --- | --- |\n\n> Quoted.\n\nPin `v1.2.3` and exit nonzero on refusal.',
  );
  assert.equal(
    adrEntry('0007-startup-refusal-exit.md', document).decision,
    'Pin `v1.2.3` and exit nonzero on refusal.',
  );
});

void test('adr index: a multi-line HTML comment before the decision is skipped', () => {
  const document = RECORD.replace(
    'Pin `v1.2.3` and exit nonzero on refusal. The daemon must not stay alive,\nsee `docs/decisions.md` for the rest.',
    '<!--\nTemplate placeholder: describe the decision.\n-->\n\nPin `v1.2.3` and exit nonzero on refusal.',
  );
  assert.equal(
    adrEntry('0007-startup-refusal-exit.md', document).decision,
    'Pin `v1.2.3` and exit nonzero on refusal.',
  );
});

void test('adr index: a shorter fence inside a longer example does not hide the decision', () => {
  const document = [
    '# ADR 0011: Keep example fences out of the index',
    '',
    '- Status: Accepted',
    '',
    '## Context',
    '',
    '````markdown',
    '```sh',
    'pnpm adr:write',
    '```',
    '````',
    '',
    '## Decision',
    '',
    'An example fence never supplies the indexed decision.',
    '',
  ].join('\n');
  assert.equal(
    adrEntry('0011-example-fences.md', document).decision,
    'An example fence never supplies the indexed decision.',
  );
});

void test('adr index: a backslash before a pipe inside a code span keeps one row', async () => {
  const entries = adrEntries([
    {
      file: '0007-startup-refusal-exit.md',
      document: RECORD.replace(
        'Pin `v1.2.3` and exit nonzero on refusal. The daemon must not stay alive,\nsee `docs/decisions.md` for the rest.',
        'Match `a\\|b` inside a code span.',
      ),
    },
  ]);
  const rendered = await renderAdrIndex(entries);
  const row =
    rendered.split('\n').find((line) => line.startsWith('| [0007]')) ?? '';
  assert.ok(row.includes(String.raw`a\|b`));
  assert.equal(columns(row), 6);
});

void test('adr index: a code span keeps a single backslash and escapes its pipe', async () => {
  const entries = adrEntries([
    {
      file: '0007-startup-refusal-exit.md',
      document: RECORD.replace(
        'Pin `v1.2.3` and exit nonzero on refusal. The daemon must not stay alive,\nsee `docs/decisions.md` for the rest.',
        'Keep `C:\\Temp` and `a|b` as written.',
      ),
    },
  ]);
  const rendered = await renderAdrIndex(entries);
  const row =
    rendered.split('\n').find((line) => line.startsWith('| [0007]')) ?? '';
  assert.ok(
    row.includes(
      String.raw`Keep ` +
        '`C:\\Temp`' +
        String.raw` and ` +
        '`a\\|b`' +
        String.raw` as written.`,
    ),
  );
  assert.equal(columns(row), 6);
});
