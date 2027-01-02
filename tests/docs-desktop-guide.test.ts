import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

for (const suffix of ['', '.es']) {
  void test(`desktop guide desktop-app${suffix}.mdx names the files that a release publishes`, async () => {
    const text = await readFile(
      new URL(
        `../apps/docs/content/docs/buyers/desktop-app${suffix}.mdx`,
        import.meta.url,
      ),
      'utf8',
    );
    const named = new Set(
      text.match(/gyblos-desktop-[\w.-]*\.(?:dmg|deb|zip|exe|msi)/g),
    );
    assert.deepEqual([...named].sort(), [
      'gyblos-desktop-darwin-arm64.dmg',
      'gyblos-desktop-linux-x64.deb',
    ]);
  });
}
