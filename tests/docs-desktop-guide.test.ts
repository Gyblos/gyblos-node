// The desktop guide explains private automatic free startup without manual credentials.
// English and Spanish also identify the archive's actual wrapper directories.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

for (const language of ['en', 'es']) {
  void test(`desktop guide ${language} describes automatic free startup and explicit privacy limits`, async () => {
    const suffix = language === 'es' ? '.es' : '';
    const text = await readFile(
      new URL(
        `../apps/docs/content/docs/buyers/desktop-app${suffix}.mdx`,
        import.meta.url,
      ),
      'utf8',
    );
    assert.match(text, /userData/);
    assert.match(text, /without.*token|sin.*token/);
    assert.match(text, /zero|cero/);
    assert.match(text, /update|actualizaci/);
    assert.doesNotMatch(text, /Choose configuration folder|Choose GYBLOS_HOME/);
    assert.match(text, /gyblos-desktop-darwin-arm64\.dmg/);
    assert.doesNotMatch(text, /darwin-arm64\.zip|Gyblos-darwin-arm64/);
    assert.match(text, /gyblos-desktop-linux-x64\.deb/);
    assert.doesNotMatch(text, /win32|Windows/);
    assert.match(text, /Gyblos Safe\s+Storage/);
    assert.match(text, /keychain|llavero/i);
    assert.match(text, /Stop\s+response/);
    assert.match(text, /partial|parcial/);
  });
}
