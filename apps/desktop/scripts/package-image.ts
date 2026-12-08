import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm, symlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { DESKTOP_PACKAGE } from './constants';

export async function macDiskImage(app: string, output: string) {
  const temporary = await mkdtemp(join(dirname(output), '.dmg-'));
  try {
    const content = join(temporary, 'content');
    await mkdir(content);
    execFileSync('ditto', [app, join(content, basename(app))], {
      stdio: 'inherit',
    });
    await symlink('/Applications', join(content, 'Applications'));
    const staged = join(temporary, 'image.dmg');
    execFileSync(
      'hdiutil',
      [
        'create',
        '-volname',
        DESKTOP_PACKAGE.name,
        '-srcfolder',
        content,
        '-fs',
        'HFS+',
        '-format',
        'UDZO',
        '-ov',
        '-quiet',
        staged,
      ],
      { stdio: 'inherit' },
    );
    await rename(staged, output);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
