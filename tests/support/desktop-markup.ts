import { createRequire } from 'node:module';

const desktop = createRequire(
  new URL('../../apps/desktop/package.json', import.meta.url),
);
const server: { renderToStaticMarkup(element: unknown): string } =
  desktop('react-dom/server');

export function renderMarkup(element: unknown) {
  return server.renderToStaticMarkup(element);
}

const react: {
  createElement<Props>(view: (props: Props) => unknown, props: Props): unknown;
} = desktop('react');

export function renderView<Props>(
  view: (props: Props) => unknown,
  props: Props,
) {
  return renderMarkup(react.createElement(view, props));
}

export function renderedText<Props>(
  view: (props: Props) => unknown,
  props: Props,
) {
  return renderView(view, props)
    .replace(/<[^>]+>/g, '|')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean);
}
