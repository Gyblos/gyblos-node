import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import {
  RENDERER_PROTOCOL,
  rendererRequestPath,
  rendererUrl,
} from '@gyblos/desktop/renderer-protocol';

void test('renderer entries load from the app origin and only its own files', () => {
  assert.equal(rendererUrl(), 'gyblos://renderer/index.html');
  assert.equal(RENDERER_PROTOCOL.SCHEME, 'gyblos');
  const root = join('/app', 'renderer');
  assert.equal(
    rendererRequestPath('gyblos://renderer/index.html', root),
    join(root, 'index.html'),
  );
  assert.equal(
    rendererRequestPath('gyblos://renderer/assets/app.js', root),
    join(root, 'assets', 'app.js'),
  );
  assert.equal(
    rendererRequestPath('gyblos://renderer/../secrets', root),
    join(root, 'secrets'),
  );
  for (const url of [
    'file:///tmp/evil.js',
    'https://renderer/index.html',
    'gyblos://other/index.html',
    'gyblos://renderer/%2F..%2F..%2Fsecrets',
    'not a url',
  ])
    assert.equal(rendererRequestPath(url, root), null);
});
