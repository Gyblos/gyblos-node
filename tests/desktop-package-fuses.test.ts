import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DESKTOP_FUSES } from '@gyblos/desktop/package-fuses';
import { WINDOWS } from '@gyblos/runtime/private-mode';

import { syntheticDesktopPackaging } from './support/desktop-packaging';

const EXPECTED = {
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  GrantFileProtocolExtraPrivileges: false,
} as const;
const OPTION_INDEX = {
  RunAsNode: 0,
  EnableNodeOptionsEnvironmentVariable: 2,
  EnableNodeCliInspectArguments: 3,
  EnableEmbeddedAsarIntegrityValidation: 4,
  OnlyLoadAppFromAsar: 5,
  GrantFileProtocolExtraPrivileges: 7,
} as const;

void test('desktop fuses disable every runtime escape and load the app only from its ASAR', () => {
  for (const [name, index] of Object.entries(OPTION_INDEX))
    assert.equal(
      DESKTOP_FUSES[index as keyof typeof DESKTOP_FUSES],
      EXPECTED[name as keyof typeof EXPECTED],
      name,
    );
  assert.deepEqual(
    Object.keys(DESKTOP_FUSES).sort(),
    Object.values(OPTION_INDEX).sort().map(String),
  );
});

void test(
  'packaging applies the fuse set to the packaged binary and asks for an ASAR with the native binding unpacked',
  { skip: WINDOWS },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-fuses-'));
    try {
      const fixture = await syntheticDesktopPackaging(root);
      await fixture.build();
      const [applied] = (await readFile(fixture.fusesLog, 'utf8'))
        .trim()
        .split('\n')
        .map(
          (line) =>
            JSON.parse(line) as {
              binary: string;
              config: Record<string, unknown>;
            },
        );
      assert.ok(applied, 'packaging applied no fuses');
      assert.equal(
        applied.binary,
        join(root, 'dist/packages/gyblos-desktop-win32-x64/gyblos-desktop.exe'),
      );
      assert.deepEqual(applied.config, {
        version: '1',
        resetAdHocDarwinSignature: true,
        ...DESKTOP_FUSES,
      });
      assert.deepEqual(
        JSON.parse(await readFile(fixture.packagerOptions, 'utf8')),
        { asar: { unpack: '**/node_modules/@number0/**/*.node' } },
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
