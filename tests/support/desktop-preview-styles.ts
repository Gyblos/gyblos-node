import { readFile } from 'node:fs/promises';

export async function previewStyles() {
  const paths = [
    'apps/desktop/src/ui/buyer-controls.css',
    'apps/desktop/src/ui/desktop-design.css',
    'apps/desktop/src/ui/buyer-dialogs.css',
    'apps/desktop/src/ui/workspace-design.css',
    'apps/desktop/src/ui/catalog.css',
    'apps/desktop/src/ui/model-menu.css',
    'apps/desktop/src/ui/thinking.css',
    'lab/tools/desktop-preview/preview.css',
  ];
  return (await Promise.all(paths.map((path) => readFile(path, 'utf8')))).join(
    '\n',
  );
}
