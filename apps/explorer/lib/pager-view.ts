import { count } from './format';
import type { Page, PagerView } from './paging';

export function numberedPager(
  page: Page<unknown>,
  href: (target: number) => string,
): PagerView {
  const hrefs: Record<number, string> = {};
  for (const target of [page.page - 1, page.page + 1])
    if (target >= 1 && target <= page.pages) hrefs[target] = href(target);
  return {
    rows: `${count(page.first)}–${count(page.last)} of ${count(page.total)}`,
    page: page.page,
    pages: page.pages,
    hrefs,
    previousLabel: 'Previous',
    nextLabel: 'Next',
  };
}
