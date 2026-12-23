import { replaceEach } from './brand-replace';

const MODAL_REWRITES: readonly [string, string][] = [
  [
    '  origin,\n}: {\n  title: string;',
    '  origin,\n  aside,\n  lead,\n}: {\n  title: string;\n  aside?: ReactNode;\n  lead?: ReactNode;',
  ],
  [
    '            {title}\n          </h2>',
    '            {lead}{title}\n            {aside}\n          </h2>',
  ],
];

export function modal(source: string, id: string, desktop: string) {
  const target = id.replaceAll('\\', '/');
  const base = desktop.replaceAll('\\', '/').replace(/\/$/, '');
  return target === `${base}/src/ui/Modal.tsx`
    ? replaceEach(source.replaceAll('\r\n', '\n'), MODAL_REWRITES)
    : source;
}
