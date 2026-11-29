import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../apps/explorer');

void test('the activity metric selector keeps a dense multi-column grid at every viewport width', () => {
  const source = readFileSync(
    join(ROOT, 'components/overview-chart.tsx'),
    'utf8',
  );
  const match = source.match(/className="([^"]*)"\s+role="group"/);
  assert.ok(match, 'the metric selector group has no class list');
  const classes = match[1]!.split(/\s+/);
  assert.ok(
    classes.includes('grid-cols-2'),
    `small phones need two columns so the fixed-width baseline chip never overflows: ${match[1]}`,
  );
  assert.ok(
    classes.includes('min-[420px]:grid-cols-3'),
    `three columns only where the card interior fits the chip: ${match[1]}`,
  );
});

void test('plain stat cards adapt to narrow containers without breaking the subgrid', () => {
  const source = readFileSync(
    join(ROOT, 'components/board/stat-card.tsx'),
    'utf8',
  );
  const frame = source.match(/const frame =\s*\n?\s*'([^']*)'/);
  assert.ok(frame, 'the plain card frame class string is missing');
  assert.ok(
    !frame[1]!.split(/\s+/).includes('@container'),
    'a size container on the frame establishes an independent formatting context, which kills grid-rows-subgrid',
  );
  const row = source.match(/className="([^"]*flex items-center gap-2[^"]*)"/);
  assert.ok(row, 'the plain card label row class list is missing');
  assert.ok(
    row[1]!.split(/\s+/).includes('@container'),
    'the label row is not the narrow-container query context',
  );
  const tile = source.match(
    /className="([^"]*bg-stat-card-icon-background[^"]*)"/,
  );
  assert.ok(tile, 'the icon tile class list is missing');
  assert.ok(
    tile[1]!.split(/\s+/).includes('@max-[7rem]:hidden'),
    'the icon tile does not drop below 7rem containers',
  );
  const label = source.match(/cx\(\s*'min-w-0 flex-1([^']*)'/);
  assert.ok(label, 'the plain card label composition is missing');
  assert.ok(
    label[1]!.includes('@max-[7rem]:text-caption-1-medium'),
    'the label does not shrink below 7rem containers',
  );
});

void test('interactive controls share one coarse-pointer height', () => {
  const styles = readFileSync(join(ROOT, 'components/board/styles.ts'), 'utf8');
  const control = styles.match(/control:\s*\n?\s*'([^']*)'/);
  assert.ok(control, 'the control surface class string is missing');
  const classes = control[1]!.split(/\s+/);
  assert.ok(
    classes.includes('h-8'),
    `every control is one coarse-pointer height, 32px: ${control[1]}`,
  );
  assert.ok(
    !classes.includes('h-11'),
    'the shared control surface must not keep primary-touch sizing',
  );
  const select = readFileSync(
    join(ROOT, 'components/board/select.tsx'),
    'utf8',
  );
  assert.ok(
    /size === 'sm' && 'h-8/.test(select),
    'small selects inherit the shared 32px coarse height',
  );
  assert.ok(
    select.includes('pointer-fine:h-7'),
    'small selects keep their compact 28px height on precise pointers',
  );
  const pagination = readFileSync(
    join(ROOT, 'boardui/components/base/pagination/pagination.tsx'),
    'utf8',
  );
  assert.ok(
    !/(^|[^\w-])size-11/.test(pagination),
    'pagination cells and steps must not use primary-touch sizing',
  );
  const buttons = readFileSync(
    join(ROOT, 'components/board/button.tsx'),
    'utf8',
  );
  const stepper = buttons.match(/stepper:\s*'([^']*)'/);
  assert.ok(stepper, 'the stepper button class list is missing');
  assert.ok(
    !/size-11/.test(stepper[1]!),
    'month steppers must not use primary-touch sizing',
  );
  const helpVariant = buttons.match(/help:\s*'([^']*)'/);
  assert.ok(helpVariant, 'the help button class list is missing');
  assert.ok(
    !/size-11/.test(helpVariant[1]!),
    'inspection triggers share the dense 32px coarse size',
  );
  const chart = readFileSync(
    join(ROOT, 'components/overview-chart.tsx'),
    'utf8',
  );
  assert.ok(
    !/size-11/.test(chart),
    'month chevrons must not use primary-touch sizing',
  );
  const help = readFileSync(join(ROOT, 'components/section-help.tsx'), 'utf8');
  assert.ok(
    !/size-11/.test(help),
    'inspection triggers share the dense 32px coarse size',
  );
  const segmented = readFileSync(
    join(ROOT, 'components/board/segmented-control.tsx'),
    'utf8',
  );
  assert.ok(
    !/min-h-11|min-w-11/.test(segmented),
    'segmented options must not use primary-touch sizing',
  );
  const segmentedTrack = readFileSync(
    join(
      ROOT,
      'boardui/components/base/segmented-control/segmented-control.tsx',
    ),
    'utf8',
  );
  assert.ok(
    segmentedTrack.includes('p-0 pointer-fine:p-1'),
    'the segmented track adds no extra padding on coarse pointers, so the ' +
      'control outer box matches the 32px controls around it',
  );
  assert.ok(
    /inset-0 overflow-hidden rounded-md/.test(segmentedTrack),
    'the selection thumb must be clipped inside a rounded layer matching ' +
      'the track curve, or an edge pill paints past the rounded track',
  );
  const header = readFileSync(join(ROOT, 'components/site-header.tsx'), 'utf8');
  assert.ok(
    !/min-h-9|size-9|min-h-11|size-11/.test(header),
    'primary rows share the same 32px coarse height as every control',
  );
  const nav = readFileSync(join(ROOT, 'components/nav-links.tsx'), 'utf8');
  assert.ok(
    !/min-h-9|min-h-11/.test(nav),
    'navigation rows share the same 32px coarse height as every control',
  );
  assert.ok(
    nav.includes('AriaMenuTrigger') &&
      nav.includes('AriaPopover') &&
      nav.includes('AriaMenuItem'),
    'the compact page menu is a floating popover, not an in-flow list',
  );
  assert.ok(
    !nav.includes('sm:block') && !nav.includes('sm:hidden'),
    'page links go inline only at md, where the whole bar fits one row',
  );
  assert.ok(
    nav.includes('MENU_POPOVER_ORIGIN_END'),
    'the right-aligned pages menu must grow from its top-right corner, ' +
      'not the default top-left origin',
  );
  const menu = readFileSync(
    join(ROOT, 'boardui/components/base/dropdown/menu-styles.ts'),
    'utf8',
  );
  assert.ok(
    menu.includes('min-h-8'),
    'select option rows keep the 32px coarse height inside the popover',
  );
  assert.ok(
    menu.includes('pointer-fine:min-h-0'),
    'select option rows fall back to compact height on precise pointers',
  );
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
  const styles = readFileSync(join(ROOT, 'components/board/styles.ts'), 'utf8');
  assert.ok(
    styles.includes("card: 'rounded-lg bg-panel'"),
    'card surfaces use the 8px surface radius',
  );
  assert.ok(
    styles.includes("panel: 'rounded-lg bg-panel'"),
    'panels separate by tone, not border, at the surface radius',
  );
  assert.ok(
    styles.includes('rounded-md'),
    'the control surface uses the 6px control radius',
  );
  const pagination = readFileSync(
    join(ROOT, 'boardui/components/base/pagination/pagination.tsx'),
    'utf8',
  );
  const radii = pagination.match(/rounded-(sm|lg|2lg|xl)/g) ?? [];
  assert.deepEqual(
    radii,
    [],
    `pagination keeps off-scale radii: ${radii.join(', ')}`,
  );
  const chart = readFileSync(
    join(ROOT, 'components/overview-chart.tsx'),
    'utf8',
  );
  assert.ok(
    chart.includes('variant="stepper"'),
    'the month chevrons use the shared stepper button',
  );
  const button = readFileSync(
    join(ROOT, 'components/board/button.tsx'),
    'utf8',
  );
  const chevron = button.match(/stepper:\s*'([^']*)'/);
  assert.ok(chevron, 'the stepper button class list is missing');
  assert.ok(
    chevron[1]!.includes('rounded-md'),
    'month chevrons do not use the control radius',
  );
  const segmented = readFileSync(
    join(
      ROOT,
      'boardui/components/base/segmented-control/segmented-control.tsx',
    ),
    'utf8',
  );
  assert.ok(
    !segmented.includes('rounded-2lg') && !segmented.includes('rounded-lg'),
    'the segmented control wrapper keeps an off-scale radius',
  );
  const menu = readFileSync(
    join(ROOT, 'boardui/components/base/dropdown/menu-styles.ts'),
    'utf8',
  );
  const menuRadii = menu.match(/rounded-(\[?[a-z0-9]+\]?)/g) ?? [];
  assert.deepEqual(
    menuRadii.filter(
      (r) => !['rounded-md', 'rounded-sm', 'rounded-lg'].includes(r),
    ),
    [],
    `select dropdown keeps off-scale radii: ${menuRadii.join(', ')}`,
  );
  assert.ok(
    menu.includes('rounded-sm'),
    'menu items nested inside the popover use the nested radius',
  );
  const help = readFileSync(join(ROOT, 'components/section-help.tsx'), 'utf8');
  assert.ok(
    help.includes('variant="help"'),
    'the help button uses the shared help variant',
  );
  const helpVariant = button.match(/help:\s*'([^']*)'/);
  assert.ok(helpVariant, 'the help button class list is missing');
  assert.ok(
    helpVariant[1]!.includes('rounded-md'),
    'a standalone button never drops below the control radius',
  );
});

void test('the selected stat card signals selection without a loud ring', () => {
  const source = readFileSync(
    join(ROOT, 'components/board/stat-card.tsx'),
    'utf8',
  );
  const pressed = source.match(/selection\.pressed && '([^']*)'/);
  assert.ok(pressed, 'the pressed-card class list is missing');
  assert.ok(
    pressed[1]!.includes('ring-signal/'),
    `the selection ring stays the signal accent but softened: ${pressed[1]}`,
  );
  assert.ok(
    !/ring-1 ring-inset ring-signal'/.test(source),
    'the selection ring must not run at full intensity',
  );
});

void test('the buyers card wrapper mirrors its stat card row spans', () => {
  const card = readFileSync(
    join(ROOT, 'components/board/stat-card.tsx'),
    'utf8',
  );
  const buyers = readFileSync(join(ROOT, 'components/buyers-card.tsx'), 'utf8');
  const wrapperSpans = [...buyers.matchAll(/row-span-(\d+)/g)].map(
    (match) => match[1],
  );
  assert.ok(
    wrapperSpans.length > 0 &&
      wrapperSpans.every((span) => card.includes(`row-span-${span}`)),
    'the buyers card wrapper must reserve only row spans its inner ' +
      'stat card variant uses, or siblings fall off the grid row again',
  );
  assert.ok(
    /variant === 'footer'\s*\?\s*'row-span-4'\s*:\s*'row-span-3'/.test(buyers),
    'the footer variant keeps the four-row span while plain keeps three',
  );
});

void test('delta badges scale up in card contexts', () => {
  const pill = readFileSync(
    join(ROOT, 'boardui/components/application/dashboard/stat-cards.tsx'),
    'utf8',
  );
  assert.ok(
    /size\?:\s*'sm'\s*\|\s*'md'/.test(pill) ||
      /size:\s*'sm'\s*\|\s*'md'/.test(pill),
    'DeltaPill has no size prop for card vs compact contexts',
  );
  const card = readFileSync(
    join(ROOT, 'components/board/stat-card.tsx'),
    'utf8',
  );
  assert.ok(
    /<DeltaChip[^>]*size="md"/.test(card) ||
      /<Pills[^>]*size/.test(card) ||
      /size:\s*'md'/.test(card),
    'stat card delta badges do not use the larger card size',
  );
});
