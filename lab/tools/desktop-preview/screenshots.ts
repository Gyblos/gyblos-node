import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { isMain } from '@gyblos/runtime';

import { buildPreview } from './build';
import { captureScreenshot } from './preview-render';

const directory = dirname(fileURLToPath(import.meta.url));

export const SCREENSHOT_SCREENS = [
  'chat',
  'connections',
  'models',
  'applications',
  'activity',
  'payments',
  'settings',
] as const;
export const SCREENSHOT_THEMES = ['dark', 'light'] as const;
export const SCREENSHOT_VIEWPORTS = [
  { name: 'wide', width: 1440 },
  { name: 'narrow', width: 720 },
] as const;

export interface ScreenshotOptions {
  out: string;
  screens?: readonly (typeof SCREENSHOT_SCREENS)[number][];
  dist?: string;
  build?: boolean;
}

export async function captureScreens(options: ScreenshotOptions) {
  const dist = options.dist ?? resolve(directory, 'dist');
  if (options.build !== false) await buildPreview(dist);
  await mkdir(options.out, { recursive: true });
  const root = await mkdtemp(join(tmpdir(), 'gyblos-screenshots-'));
  const index = pathToFileURL(resolve(dist, 'index.html'));
  const files: string[] = [];
  try {
    for (const screen of options.screens ?? SCREENSHOT_SCREENS)
      for (const viewport of SCREENSHOT_VIEWPORTS)
        for (const theme of SCREENSHOT_THEMES) {
          const url = new URL(index.href);
          url.search = new URLSearchParams({ screen, theme }).toString();
          const file = join(
            options.out,
            `${screen}-${viewport.name}-${theme}.png`,
          );
          await captureScreenshot(
            join(root, `${screen}-${viewport.name}-${theme}`),
            url,
            viewport.width,
            file,
            { theme },
          );
          files.push(file);
        }
    return files;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function main(argv: readonly string[] = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      out: { type: 'string' },
      screen: { type: 'string' },
    },
  });
  const out =
    values.out ?? (await mkdtemp(join(tmpdir(), 'gyblos-screenshot-set-')));
  const selected = values.screen
    ? SCREENSHOT_SCREENS.filter((screen) => screen === values.screen)
    : undefined;
  if (values.screen && selected?.length === 0) {
    process.stderr.write(`Unknown screen ${JSON.stringify(values.screen)}.\n`);
    process.exitCode = 1;
    return;
  }
  const files = await captureScreens({ out, screens: selected });
  process.stdout.write(`${JSON.stringify({ out, files }, null, 2)}\n`);
}

if (isMain(import.meta.url, process.argv[1])) await main();
