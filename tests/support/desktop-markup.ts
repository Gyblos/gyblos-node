import { createRequire } from 'node:module';

const desktop = createRequire(
  new URL('../../apps/desktop/package.json', import.meta.url),
);
const server: { renderToStaticMarkup(element: unknown): string } =
  desktop('react-dom/server');

export function renderMarkup(element: unknown) {
  return server.renderToStaticMarkup(element);
}
