import { replaceEach } from './brand-replace';

const MODAL_REWRITES: readonly [string, string][] = [
  [
    '  lead,\n}: {\n  title: string;',
    '  lead,\n  aside,\n}: {\n  title: string;\n  aside?: ReactNode;',
  ],
  [
    '            {title}\n          </h2>',
    '            {title}\n            {aside}\n          </h2>',
  ],
];

export function modal(source: string, id: string, desktop: string) {
  const target = id.replaceAll('\\', '/');
  const base = desktop.replaceAll('\\', '/').replace(/\/$/, '');
  return target === `${base}/src/ui/Modal.tsx`
    ? replaceEach(source.replaceAll('\r\n', '\n'), MODAL_REWRITES)
    : source;
}
