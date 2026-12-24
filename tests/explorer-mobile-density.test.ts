import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../apps/explorer');

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

void test('interactive controls share one coarse-pointer height', () => {
  const styles = read('components/board/styles.ts');
  assert.match(styles, /control:\s*'h-8 rounded-md /);
  const buttons = read('components/board/button.tsx');
  assert.match(buttons, /CONTROL_BUTTON =\s*'inline-flex h-8 /);
  assert.match(buttons, /icon: 'inline-grid size-8 .*pointer-fine:size-6'/);
  assert.match(buttons, /text: 'inline-flex h-8 .*pointer-fine:h-6'/);
  const select = read('components/board/select.tsx');
  assert.ok(select.includes("size === 'sm' && 'h-8 pointer-fine:h-7'"));
  const segmented = read('components/board/segmented-control.tsx');
  assert.match(segmented, /className="h-8 items-center /);
  assert.ok(!/min-h-11|min-w-11/.test(segmented));
  const track = read(
    'boardui/components/base/segmented-control/segmented-control.tsx',
  );
  assert.ok(
    /inset-0 overflow-hidden rounded-md/.test(track),
    'the selection thumb stays inside a rounded layer matching the track',
  );
  const menu = read('boardui/components/base/dropdown/menu-styles.ts');
  assert.ok(menu.includes('min-h-8 pointer-fine:min-h-0'));
});

void test('the selected option of a segmented control has the same gap on every side', () => {
  const track = read(
    'boardui/components/base/segmented-control/segmented-control.tsx',
  );
  assert.match(track, /SOLID_TRACK = 'bg-segmented-control-background p-0\.5'/);
  const control = read('components/board/segmented-control.tsx');
  assert.match(control, /className="h-8 items-center border border-edge"/);
  const [, option] = /className="h-\[(\d+)px\] /.exec(control) ?? [];
  const [box, border, gap] = [32, 1, 2];
  assert.equal(Number(option), box - 2 * (border + gap));
});

void test('the options of a segmented control are words only', () => {
  assert.doesNotMatch(read('components/board/segmented-control.tsx'), /icon/i);
});

void test('a strip of six figures gives each one half of a phone', () => {
  assert.match(
    read('components/board/figure-strip.tsx'),
    /6: 'grid-cols-2 sm:grid-cols-3 xl:grid-cols-6'/,
  );
});

void test('a strip of seven figures leaves no empty place in its last row', () => {
  assert.match(
    read('components/board/figure-strip.tsx'),
    /7: 'grid-cols-2 max-xl:\[&>:last-child\]:col-span-2 md:grid-cols-4 xl:grid-cols-7'/,
  );
});

void test('phones reach every page from a bottom tab bar with touch-size targets', () => {
  const nav = read('components/site-nav.tsx');
  assert.match(nav, /sticky bottom-0 [^"]*env\(safe-area-inset-bottom\)/);
  assert.match(nav, /min-h-11/);
  assert.ok(nav.includes('md:hidden') && nav.includes('max-md:hidden'));
});

void test('control density follows the pointer, never the window width', () => {
  const dirs = [join(ROOT, 'components'), join(ROOT, 'boardui/components')];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
    }
  };
  dirs.forEach(walk);
  const widthGated =
    /\b(?:sm|md|lg|xl|2xl|max-\w+|min-\[[^\]]*\]|max-\[[^\]]*\]):pointer-fine:/;
  for (const path of files) {
    const source = readFileSync(path, 'utf8');
    const hit = source.match(widthGated);
    assert.ok(
      !hit,
      `${relative(ROOT, path)} scopes a compact size behind ${hit?.[0]}, ` +
        'so the same control renders dense on a wide fine-pointer screen ' +
        'but enlarged in a narrow window — density must follow the pointer only',
    );
  }
});

void test('radii follow the surface-control-nested scale', () => {
  const styles = read('components/board/styles.ts');
  assert.ok(styles.includes("panel: 'rounded-lg bg-panel'"));
  for (const path of [
    'boardui/components/base/segmented-control/segmented-control.tsx',
    'boardui/components/base/dropdown/menu-styles.ts',
    'components/board/button.tsx',
  ]) {
    const source = read(path);
    const radii = source.match(/rounded-(\[[^\]]+\]|[a-z0-9]+)/g) ?? [];
    assert.deepEqual(
      radii.filter((radius) => !['rounded-md', 'rounded-sm'].includes(radius)),
      [],
      path,
    );
  }
  assert.ok(
    read('boardui/components/base/dropdown/menu-styles.ts').includes(
      'rounded-sm',
    ),
    'menu items nested inside the popover use the nested radius',
  );
});
