import assert from 'node:assert/strict';
import { readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { buildJourneyApp } from '../support/desktop-journey-app';
import { JOURNEY_TIMES } from '../support/desktop-journey-constants';
import { begin, openApp } from '../support/desktop-journey-setup';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

void test(
  'the real app retries a missing workspace without allowing page navigation',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(context, { models: [] }, async (network, report) => {
      const { journey } = await begin(network, report);
      await report.unwatch();
      await journey.app.quit();

      const { dist } = await buildJourneyApp();
      const assets = join(dist, 'renderer', 'assets');
      const file = (await readdir(assets)).find((name) =>
        /^desktop-app-.*\.js$/.test(name),
      );
      assert.ok(file);
      const chunk = join(assets, file);
      const missing = chunk + '.missing';
      await rename(chunk, missing);
      try {
        await openApp(journey, journey.computer);
        const { app, screen } = journey;
        assert.ok(
          await screen.until(
            () => screen.can('button', 'Retry'),
            JOURNEY_TIMES.findMs,
          ),
        );
        await app.evaluate("location.assign('?probe=1')");
        await delay(JOURNEY_TIMES.clickMs);
        assert.equal(await app.evaluate('location.search'), '');
        assert.ok(await screen.can('button', 'Retry'));
      } finally {
        await rename(missing, chunk);
      }

      const { app, screen } = journey;
      await screen.click('Retry');
      assert.ok(
        await screen.until(
          async () =>
            (await app
              .evaluate("Boolean(document.querySelector('#app-workspace'))")
              .catch(() => false)) === true,
          JOURNEY_TIMES.findMs,
        ),
        'Retry did not restore the signed-in workspace',
      );
      assert.equal(await app.evaluate('location.search'), '');
      return app;
    }),
);
