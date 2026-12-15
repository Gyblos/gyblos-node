import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { isMain } from '@gyblos/runtime';

import {
  SCENARIO_COMMANDS,
  SCENARIO_OPTIONS,
  SCENARIO_TOOL,
} from './constants';
import { ScenarioRig } from './rig';
import {
  findScenarios,
  scenarioNamed,
  SCENARIOS,
  type ScenarioDefinition,
} from './scenarios';
import type { TranscriptRecord } from './types';

function renderList(scenarios: readonly ScenarioDefinition[]) {
  const lines = [`Scenarios (${scenarios.length})`, ''];
  for (const scenario of scenarios) {
    lines.push(
      scenario.name,
      `  behaviour: ${scenario.behaviour}`,
      `  entry: ${scenario.entry}`,
      `  files: ${scenario.files.join(', ')}`,
      `  final journal: ${scenario.expectedJournal}`,
      '',
    );
  }
  return lines.join('\n');
}

function finalJournal(records: readonly TranscriptRecord[]) {
  return records.filter((record) => record.kind === 'journal').at(-1) ?? null;
}

export async function main(argv: readonly string[] = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      [SCENARIO_OPTIONS.JSONL]: { type: 'string' },
      [SCENARIO_OPTIONS.FIND]: { type: 'string' },
    },
  });
  const command = positionals[0] ?? SCENARIO_COMMANDS.LIST;
  if (command === SCENARIO_COMMANDS.LIST) {
    const found = values.find ? findScenarios(values.find) : SCENARIOS;
    process.stdout.write(renderList(found));
    return;
  }
  const definition = scenarioNamed(command);
  if (!definition) {
    process.stderr.write(
      `Unknown scenario ${JSON.stringify(command)}. Run "pnpm lab:scenario list".\n`,
    );
    process.exitCode = 1;
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), SCENARIO_TOOL.filePrefix));
  const path = values.jsonl ?? join(directory, `${definition.name}.jsonl`);
  await mkdir(dirname(path), { recursive: true });
  const rig = await ScenarioRig.create(path, definition.name);
  let failure: unknown;
  try {
    await definition.run(rig);
  } catch (error) {
    failure = error;
  }
  try {
    await rig.finish();
  } catch (error) {
    failure ??= error;
  }
  if (failure !== undefined) {
    process.stderr.write(`transcript: ${path}\n`);
    throw failure;
  }
  const records = await rig.transcript.read();
  process.stdout.write(
    `${JSON.stringify(
      {
        scenario: definition.name,
        file: path,
        records: records.length,
        finalJournal: finalJournal(records),
      },
      null,
      2,
    )}\n`,
  );
}

if (isMain(import.meta.url, process.argv[1])) await main();
