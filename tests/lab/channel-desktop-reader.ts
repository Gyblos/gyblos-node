import { after, before, test } from 'node:test';

import { desktopReaders } from '../support/channel-reader-desktop';
import {
  candidate,
  createPool,
  releasedPoolWriter,
} from '../support/channel-release-pool';

const resources = new AsyncDisposableStack();
after(() => resources.disposeAsync());
let released: typeof candidate;
let compare: Awaited<ReturnType<typeof desktopReaders>>;
before(async () => {
  compare = await desktopReaders(resources);
  released = await releasedPoolWriter();
});

for (const writer of ['beta21', 'candidate'] as const)
  for (const state of ['empty', 'open', 'uncertain'] as const)
    void test(
      'packaged Desktop utilities restart across ' +
        writer +
        ' ' +
        state +
        ' channels',
      () =>
        compare(writer, state, (home) =>
          createPool(
            writer === 'beta21' ? released : candidate,
            home,
            state === 'uncertain',
            '1000000',
          ),
        ),
    );
