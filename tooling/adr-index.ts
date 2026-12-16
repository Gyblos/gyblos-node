import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { format, resolveConfig } from 'prettier';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const ADR_DIRECTORY = 'docs/adr';
export const ADR_INDEX = 'docs/adr/README.md';

const ADR_FILE = /^(\d{4})-[a-z0-9-]+\.md$/;
const ADR_HEADING = /^# ADR (\d{4}): (.+)$/;
const STATUS_FIELD = /^- Status: (.+)$/;
const DECISION_HEADING = /^## (?:proposed )?decision\b/i;
const SUPERSEDED = /^Superseded by \[ADR (\d{4})\]/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const LIST_MARKER = /^\s*(?:[-*]|\d+[.)])\s+/;
const EMPHASIS = /(?:\*\*|__)(.+?)(?:\*\*|__)/g;
const DECISION_LIMIT = 200;
const SKIP_LINE = /^(?:#{1,6}\s|>|\|)/;

export interface AdrEntry {
  number: string;
  title: string;
  status: string;
  decision: string;
  file: string;
}

export interface AdrSource {
  file: string;
  document: string;
}

function balanced(text: string): string {
  const parts = text.split('`');
  return parts.length % 2 === 1 ? text : parts.slice(0, -1).join('`');
}

function firstSentence(text: string): string {
  let inCode = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '`') inCode = !inCode;
    const ends = character === '.' || character === '!' || character === '?';
    if (!ends || inCode) continue;
    const next = text[index + 1];
    if (next === undefined || next === ' ') return text.slice(0, index + 1);
  }
  return text;
}

function shortened(text: string): string {
  if (text.length <= DECISION_LIMIT) return text;
  const cut = text.slice(0, DECISION_LIMIT);
  const space = cut.lastIndexOf(' ');
  return `${space > 0 ? cut.slice(0, space) : cut}…`;
}

function collapsed(text: string): string {
  return text.replace(EMPHASIS, '$1').replace(/\s+/g, ' ').trim();
}

function unfenced(document: string): string[] {
  const lines: string[] = [];
  let marker: string | undefined;
  let length = 0;
  for (const line of document.split('\n')) {
    const fence = FENCE.exec(line);
    if (marker === undefined) {
      if (fence === null) lines.push(line);
      else {
        marker = fence[1]?.[0];
        length = fence[1]?.length ?? 0;
      }
      continue;
    }
    const closes =
      fence !== null &&
      fence[1]?.[0] === marker &&
      (fence[1]?.length ?? 0) >= length &&
      (fence[2] ?? '').trim().length === 0;
    if (closes) marker = undefined;
  }
  return lines;
}

function decisionText(document: string): string {
  const lines = unfenced(document);
  const start = lines.findIndex((line) => DECISION_HEADING.test(line));
  if (start < 0) return '';
  const paragraph: string[] = [];
  let inComment = false;
  for (const line of lines.slice(start + 1)) {
    const text = line.trim();
    if (inComment) {
      if (text.includes('-->')) inComment = false;
      continue;
    }
    if (text.startsWith('<!--')) {
      if (!text.includes('-->')) inComment = true;
      continue;
    }
    if (text.length === 0 || SKIP_LINE.test(text)) {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(text);
  }
  return collapsed(paragraph.join(' ').replace(LIST_MARKER, ''));
}

function statusLabel(field: string): string {
  const superseded = SUPERSEDED.exec(field);
  if (superseded !== null) return `Superseded by ${superseded[1]}`;
  const boundary = field.indexOf(';');
  return (boundary < 0 ? field : field.slice(0, boundary)).trim();
}

export function adrEntry(file: string, document: string): AdrEntry {
  const named = ADR_FILE.exec(file);
  if (named === null)
    throw new Error(
      `${ADR_DIRECTORY}/${file}: not an ADR file name; use NNNN-lowercase-title.md.`,
    );
  const lines = document.split('\n');
  const heading = ADR_HEADING.exec(lines[0] ?? '');
  if (heading === null)
    throw new Error(
      `${ADR_DIRECTORY}/${file}: the first line must be "# ADR NNNN: Title".`,
    );
  if (heading[1] !== named[1])
    throw new Error(
      `${ADR_DIRECTORY}/${file}: the heading numbers ADR ${heading[1]}.`,
    );
  const status = unfenced(document)
    .map((line) => STATUS_FIELD.exec(line))
    .find((match) => match !== null);
  if (status === undefined)
    throw new Error(`${ADR_DIRECTORY}/${file}: add a "- Status: ..." field.`);
  const decision = shortened(balanced(firstSentence(decisionText(document))));
  if (decision.length === 0)
    throw new Error(`${ADR_DIRECTORY}/${file}: add a "## Decision" section.`);
  return {
    number: heading[1] ?? '',
    title: heading[2]?.trim() ?? '',
    status: statusLabel(status[1] ?? ''),
    decision,
    file,
  };
}

export function adrEntries(sources: readonly AdrSource[]): AdrEntry[] {
  const entries = sources.map((source) =>
    adrEntry(source.file, source.document),
  );
  const seen = new Map<string, string>();
  for (const entry of entries) {
    const owner = seen.get(entry.number);
    if (owner !== undefined)
      throw new Error(
        `${ADR_DIRECTORY}: ADR ${entry.number} appears in ${owner} and ${entry.file}.`,
      );
    seen.set(entry.number, entry.file);
  }
  return entries.sort((left, right) => left.number.localeCompare(right.number));
}

export async function adrSources(root: string): Promise<AdrSource[]> {
  const directory = join(root, ADR_DIRECTORY);
  const records = (await readdir(directory, { withFileTypes: true })).filter(
    (entry) => /\.md$/i.test(entry.name) && entry.name !== 'README.md',
  );
  for (const record of records)
    if (!record.isFile())
      throw new Error(
        `${ADR_DIRECTORY}/${record.name}: must be a regular file, not a link or a directory.`,
      );
  return Promise.all(
    records.map(async (record) => ({
      file: record.name,
      document: await readFile(join(directory, record.name), 'utf8'),
    })),
  );
}

function cell(text: string): string {
  let out = '';
  let inCode = false;
  let index = 0;
  while (index < text.length) {
    const character = text[index];
    if (character === '`') {
      inCode = !inCode;
      out += character;
      index += 1;
      continue;
    }
    if (character === '\\') {
      let run = 0;
      while (text[index + run] === '\\') run += 1;
      if (text[index + run] === '|') {
        const kept = inCode ? (run % 2 === 1 ? run : run + 1) : run * 2 + 1;
        out += `${'\\'.repeat(kept)}|`;
        index += run + 1;
        continue;
      }
      out += '\\'.repeat(inCode ? run : run * 2);
      index += run;
      continue;
    }
    if (character === '|') out += '\\|';
    else out += character;
    index += 1;
  }
  return out;
}

function table(entries: readonly AdrEntry[]): string {
  const rows = entries.map(
    (entry) =>
      `| [${entry.number}](${entry.file}) | ${cell(entry.title)} | ${cell(entry.status)} | ${cell(entry.decision)} |`,
  );
  return [
    '| ADR | Title | Status | Decision |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

export async function renderAdrIndex(
  entries: readonly AdrEntry[],
): Promise<string> {
  const document = [
    '# Architecture decision records',
    '',
    'Durable engineering decisions live here instead of in source comments: each record keeps its context, the decision and its consequences. This table is generated from the records beside it, so add or edit a record and regenerate it with `pnpm adr:write`; `pnpm adr:check` fails, inside `pnpm lint`, while the table is stale.',
    '',
    table(entries),
    '',
  ].join('\n');
  return format(document, {
    ...(await resolveConfig(join(ROOT, ADR_INDEX))),
    filepath: join(ROOT, ADR_INDEX),
    parser: 'markdown',
  });
}

export async function adrIndexIssues(root: string): Promise<string[]> {
  const entries = adrEntries(await adrSources(root));
  return adrIssuesFor(root, entries);
}

async function adrIssuesFor(
  root: string,
  entries: readonly AdrEntry[],
): Promise<string[]> {
  const expected = await renderAdrIndex(entries);
  let current: string;
  try {
    current = await readFile(join(root, ADR_INDEX), 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error;
    return [`${ADR_INDEX}: missing; run pnpm adr:write to generate it.`];
  }
  if (current !== expected)
    return [
      `${ADR_INDEX}: the index is stale against ${entries.length} ADR ${entries.length === 1 ? 'file' : 'files'}; run pnpm adr:write to regenerate it.`,
    ];
  return [];
}

async function run() {
  const command = process.argv[2] ?? 'check';
  if (command === 'write') {
    const entries = adrEntries(await adrSources(ROOT));
    await writeFile(join(ROOT, ADR_INDEX), await renderAdrIndex(entries));
    console.log(
      `ADR index written to ${ADR_INDEX}: ${entries.length} records.`,
    );
    return;
  }
  if (command !== 'check') throw new Error('Usage: adr-index.ts check | write');
  const issues = await adrIndexIssues(ROOT);
  if (issues.length > 0) {
    for (const issue of issues) console.error(issue);
    process.exitCode = 1;
    return;
  }
  const entries = adrEntries(await adrSources(ROOT));
  console.log(`ADR index: ${entries.length} records.`);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  void run().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'ADR index check failed.',
    );
    process.exitCode = 1;
  });
