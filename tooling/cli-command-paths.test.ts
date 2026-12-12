import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CLI_COMMAND_TABLES,
  cliCommandPaths,
  type CliCommandTables,
} from './cli-e2e-coverage';

const MARKER = 'zzmarker';

function isTableKey(key: string): key is keyof CliCommandTables {
  return Object.hasOwn(CLI_COMMAND_TABLES, key);
}

void test('every command table contributes its words to the derived paths', () => {
  for (const key of Object.keys(CLI_COMMAND_TABLES).filter(isTableKey)) {
    const tables: CliCommandTables = {
      ...CLI_COMMAND_TABLES,
      [key]: { ...CLI_COMMAND_TABLES[key], MARKER },
    };
    const contributed = cliCommandPaths(tables).some(
      (path) => path === MARKER || path.endsWith(` ${MARKER}`),
    );
    assert.equal(contributed, true, `${key} contributes no path`);
  }
});
