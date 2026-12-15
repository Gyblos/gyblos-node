import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUYER_CHANNEL_STATES,
  BUYER_CHANNEL_VIEW_TRANSITIONS,
} from '@gyblos/node/constants';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DOCUMENT = 'docs/payment-sessions-states.md';
const BEGIN = '<!-- statechart:begin -->';
const END = '<!-- statechart:end -->';
const ANY = 'any';

function transitions() {
  const lines: string[] = [];
  for (const rule of BUYER_CHANNEL_VIEW_TRANSITIONS) {
    const sources = rule.from === ANY ? [ANY] : rule.from;
    for (const source of sources)
      if (source !== rule.to)
        lines.push(`  ${source} --> ${rule.to} : ${rule.cause}`);
  }
  return lines;
}

export function statechart() {
  const lines = [
    '```mermaid',
    'stateDiagram-v2',
    `  state "any row" as ${ANY}`,
    ...transitions(),
    '  closed --> [*]',
    '```',
  ];
  const rendered = lines.join('\n');
  for (const state of Object.values(BUYER_CHANNEL_STATES))
    if (!rendered.includes(state))
      throw new Error(`Statechart omits the ${state} state.`);
  return rendered;
}

export function rendered(document: string) {
  const start = document.indexOf(BEGIN);
  const end = document.indexOf(END);
  if (start < 0 || end < start)
    throw new Error(`${DOCUMENT} has no statechart markers.`);
  return `${document.slice(0, start + BEGIN.length)}\n\n${statechart()}\n\n${document.slice(end)}`;
}

async function run() {
  const command = process.argv[2] ?? 'check';
  const path = resolve(ROOT, DOCUMENT);
  const current = await readFile(path, 'utf8');
  const next = rendered(current);
  if (command === 'write') {
    await writeFile(path, next);
    console.log(`Statechart written to ${DOCUMENT}.`);
    return;
  }
  if (command !== 'check')
    throw new Error('Usage: statechart.ts check | write');
  if (next !== current) {
    console.error(
      `${DOCUMENT}: the checked statechart is stale; run pnpm statechart:write.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `Statechart: ${BUYER_CHANNEL_VIEW_TRANSITIONS.length} rules over ${Object.keys(BUYER_CHANNEL_STATES).length} states.`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  void run().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'Statechart check failed.',
    );
    process.exitCode = 1;
  });
