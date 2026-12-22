import { CHANNEL_PATH, PAGES } from './constants';

const detailSections = new Set<string>([
  PAGES.sellers,
  PAGES.models,
  PAGES.transactions,
]);
export const isCurrentPage = (pathname: string, href: string) =>
  pathname === href ||
  (detailSections.has(href) && pathname.startsWith(`${href}/`)) ||
  (href === PAGES.transactions && pathname.startsWith(`${CHANNEL_PATH}/`));
