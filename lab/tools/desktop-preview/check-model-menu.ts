const maxAttempts = 500;
const pollMs = 20;
const maxRowPx = 36;
const minFilters = 9;
const maxEdgePx = 12;
const maxNameGapPx = 40;
const minArtPx = 13;
const maxArtPx = 16;
const roomyComposerPx = 576;
const maxTermPx = 20;
const minMorphFrames = 4;
const frameMs = 40;
const isOpening = (animation: Animation) =>
  animation instanceof CSSTransition && animation.playState === 'running';

async function waitFor<T>(read: () => T | null | undefined, reason: string) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(reason);
}
const click = async (selector: string) =>
  (
    await waitFor(
      () => document.querySelector<HTMLElement>(selector),
      'Missing ' + selector,
    )
  ).click();

function steadyFrames() {
  const paint = window.requestAnimationFrame.bind(window);
  let running: number | undefined;
  window.requestAnimationFrame = (callback) => {
    const now = (running ?? performance.now()) + frameMs;
    return paint(() => {
      running = now;
      try {
        callback(now);
      } finally {
        running = undefined;
      }
    });
  };
}

const middle = (element: Element | null | undefined) => {
  if (!element) throw new Error('Missing a part of the menu');
  const box = element.getBoundingClientRect();
  return box.top + box.height / 2;
};

export async function checkModelMenu(sellers: boolean) {
  await click('.ui-model-trigger');
  if (sellers) {
    await click('.gy-option .dropdown-row[data-model]');
    await waitFor(
      () => document.querySelector('.preview-seller-flyout:popover-open'),
      'The seller panel did not open',
    );
  }
  await document.fonts.ready;
  const rows = Array.from(document.querySelectorAll('.gy-option'));
  if (!rows.length) throw new Error('Missing rows');
  for (const row of rows)
    if (row.getBoundingClientRect().height > maxRowPx)
      throw new Error('A name is crushed: ' + row.textContent);
  const menu = await waitFor(
    () => document.querySelector('.gy-picker:popover-open'),
    'The menu is closed',
  );
  if (
    getComputedStyle(menu, '::backdrop').backgroundColor === 'rgba(0, 0, 0, 0)'
  )
    throw new Error('The page behind the menu is not dimmed');
  const card = document.querySelector('.gy-inspector');
  if (!card) throw new Error('Missing the details card');
  await waitFor(
    () => card.checkVisibility({ visibilityProperty: true }) !== sellers,
    'The details card shows only without the seller panel',
  );
  const composer = document.querySelector('.composer-bottom');
  const roomy =
    !!composer && composer.getBoundingClientRect().width >= roomyComposerPx;
  const marked = document.querySelectorAll('.gy-option [data-active="true"]');
  if (marked.length !== 1) throw new Error('Marked rows: ' + marked.length);
  const flyout = document.querySelector('.preview-seller-flyout:popover-open');
  if (sellers) {
    const title = flyout?.querySelector('strong')?.textContent;
    if (!title || !marked[0]?.textContent?.includes(title))
      throw new Error('The marked row is not the open model: ' + title);
    if (
      getComputedStyle(flyout).backgroundColor !==
      getComputedStyle(menu).backgroundColor
    )
      throw new Error('The seller panel has another surface');
  }
  let gap = Infinity;
  for (const row of sellers ? [] : rows) {
    const price = row.querySelector('.gy-rate')?.getBoundingClientRect();
    const name = row.querySelector('.ui-item-title strong');
    if (!price || !name) throw new Error('A row lost its name or price');
    if (row.getBoundingClientRect().right - price.right > maxEdgePx)
      throw new Error('Empty space after the price: ' + row.textContent);
    gap = Math.min(gap, price.left - name.getBoundingClientRect().right);
  }
  if (!sellers && gap > maxNameGapPx)
    throw new Error('Names and prices are too far apart: ' + gap);
  for (const art of document.querySelectorAll('.gy-labs .model-mark > span')) {
    const { width } = art.getBoundingClientRect();
    if (width < minArtPx || width > maxArtPx)
      throw new Error('A logo has another size: ' + width);
  }
  const families = (scope: string) =>
    Array.from(
      document.querySelectorAll<HTMLElement>(scope + ' .model-mark'),
      (mark) => mark.dataset.family,
    );
  const listed = new Set(families('.gy-option'));
  for (const family of families('.gy-labs'))
    if (!listed.has(family))
      throw new Error('A filter and its models use other logos: ' + family);
  const rail = document.querySelector('.gy-labs');
  if (!rail || rail.querySelectorAll('button').length < minFilters)
    throw new Error('The publisher logos are missing');
  if (rail.scrollHeight > rail.clientHeight + 1)
    throw new Error('The publisher logos are cut');
  const filters = rail.querySelectorAll('button');
  const level = (
    filter: Element | null | undefined,
    target: Element | null | undefined,
  ) => Math.abs(middle(filter) - middle(target)) <= 1;
  if (!level(filters[0], menu.querySelector('.ui-search')))
    throw new Error('The first filter is not level with the search');
  if (
    !level(
      filters[filters.length - 1],
      menu.querySelector('.preview-menu-actions button'),
    )
  )
    throw new Error('The last filter is not level with the footer');
  if (!sellers) {
    if (!card.querySelector('dl')?.checkVisibility())
      throw new Error('The details card with the ASCII logo is gone');
    const place = card.getBoundingClientRect();
    const beside = place.left >= menu.getBoundingClientRect().right;
    if (roomy && !beside)
      throw new Error('The details card is not beside the menu');
    if (
      place.left < 0 ||
      place.top < 0 ||
      place.right > window.innerWidth ||
      place.bottom > window.innerHeight
    )
      throw new Error('The details card is outside the window');
    const drawing = () => card.querySelector('.logo-art')?.textContent?.trim();
    const first = await waitFor(
      drawing,
      'The details card lost its ASCII logo',
    );
    const art = card.querySelector('.logo-art')?.getBoundingClientRect();
    const facts = card.querySelector('dl')?.getBoundingClientRect();
    if (!art || !facts || art.bottom > facts.top + 1)
      throw new Error('The ASCII logo covers the prices');
    const other = document.querySelector<HTMLElement>(
      '.gy-option:has(.model-mark[data-family="openai"]) button',
    );
    if (!other) throw new Error('Missing a model of another publisher');
    other.focus();
    await waitFor(() => {
      const next = drawing();
      return next && next !== first;
    }, 'The ASCII logo does not follow the model');
    if (
      roomy &&
      getComputedStyle(card).borderRadius !==
        getComputedStyle(menu).borderRadius
    )
      throw new Error('The card and the menu have other corners');
    const face = (selector: string) => {
      const title = menu.querySelector(selector);
      return title && getComputedStyle(title).font;
    };
    if (face('.gy-label strong') !== face('.gy-option strong'))
      throw new Error('The card title and the rows use other type');
    for (const term of card.querySelectorAll('dt'))
      if (term.getBoundingClientRect().height > maxTermPx)
        throw new Error('A card label is on two lines: ' + term.textContent);
    const paid = card.getBoundingClientRect().height;
    for (const row of rows) {
      row.querySelector('button')?.focus();
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (Math.abs(card.getBoundingClientRect().height - paid) > 1)
        throw new Error('The card changes height: ' + row.textContent);
    }
  }
  if (sellers && roomy && menu.hasAttribute('data-split'))
    throw new Error('The menu shrinks when the sellers open');
  if (!sellers) {
    const full = menu.getBoundingClientRect().height;
    await click('.gy-labs [aria-label="Google"]');
    await waitFor(
      () => document.querySelectorAll('.gy-option').length < rows.length,
      'The filter did nothing',
    );
    if (Math.abs(menu.getBoundingClientRect().height - full) > 1)
      throw new Error('The menu changes height when filtered');
  }
  const footer = document.querySelector('.preview-menu-actions');
  if (!footer || footer.scrollWidth > footer.clientWidth + 1)
    throw new Error('The footer is cut');
  document.documentElement.dataset.probePassed = 'yes';
}

export async function checkModelMotion() {
  await click('.ui-model-trigger');
  const menu = await waitFor(
    () => document.querySelector('.gy-picker:popover-open'),
    'The menu is closed',
  );
  if (
    !getComputedStyle(menu, '::backdrop').transitionProperty.includes('opacity')
  )
    throw new Error('The page dims without a transition');
  const art = await waitFor(
    () =>
      menu.querySelector('.logo-art')?.textContent?.trim()
        ? menu.querySelector('.logo-art')
        : null,
    'Missing the ASCII logo',
  );
  await waitFor(
    () => !menu.getAnimations({ subtree: true }).some(isOpening),
    'The menu never settles',
  );
  const highlight = await waitFor(
    () => menu.querySelector('.gy-highlight'),
    'Missing the moving highlight',
  );
  const target = await waitFor(
    () =>
      document.querySelector<HTMLElement>(
        '.gy-option:has(.model-mark[data-family="openai"]) button',
      ),
    'Missing a model of another publisher',
  );
  target.scrollIntoView({ block: 'center' });
  const frames = new Set<string>();
  const observer = new MutationObserver(() =>
    frames.add(art.textContent ?? ''),
  );
  observer.observe(art, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  let moved = false;
  highlight.addEventListener('transitionrun', () => (moved = true));
  steadyFrames();
  target.focus();
  await waitFor(() => moved, 'The highlight jumps between rows');
  await waitFor(
    () =>
      !highlight.getAnimations().length &&
      Math.abs(middle(highlight) - middle(target)) <= 1,
    'The highlight is not on the row',
  );
  await waitFor(
    () => frames.size >= minMorphFrames,
    'The ASCII logo changes at once',
  );
  observer.disconnect();
  document.documentElement.dataset.probePassed = 'yes';
}
