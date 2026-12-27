import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { REPOSITORY_ROOT } from './node-config-fixtures';

const PAGES = 'apps/docs/content/docs';
const BLOCK = /^```(\w+)\n([\s\S]*?)^```$/gm;
const SHELLS = ['sh', 'powershell'];
const COMMAND = 'gyblos ';
const WRITTEN = /^\s*(?:sudo |\$ )?gyblos /gm;

export async function cliE2eGuide(page: string) {
  const text = await readFile(
    join(REPOSITORY_ROOT, PAGES, `${page}.mdx`),
    'utf8',
  );
  const blocks = [...text.matchAll(BLOCK)].map(([, language, content]) => ({
    language: language!,
    lines: content!.replaceAll('\\\n', '').split('\n'),
  }));
  const commands = blocks
    .filter((block) => SHELLS.includes(block.language))
    .flatMap((block) => block.lines)
    .filter((line) => line.startsWith(COMMAND))
    .map((line) => line.trim().replaceAll(/ +/g, ' '));
  assert.equal(
    commands.length,
    text.match(WRITTEN)?.length,
    `${page} has a gyblos command this reader does not follow`,
  );
  let next = 0;
  const take = (command: string) => {
    assert.equal(command, commands[next], `guide command ${next + 1}`);
    next++;
  };
  return {
    commands,
    words(command: string, replace: Readonly<Record<string, string>> = {}) {
      take(command);
      return command
        .split(' ')
        .slice(1)
        .map((word) => replace[word] ?? word);
    },
    elsewhere: (...skipped: string[]) => skipped.forEach(take),
    setting(start: string) {
      const line = blocks
        .filter((block) => block.language === 'toml')
        .flatMap((block) => block.lines)
        .find((entry) => entry.startsWith(start));
      assert.ok(line, `guide setting ${start}`);
      return line;
    },
    finished: () => assert.deepEqual(commands.slice(next), []),
  };
}
