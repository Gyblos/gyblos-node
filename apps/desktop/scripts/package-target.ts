import { join } from 'node:path';

import {
  DESKTOP_PACKAGE,
  DESKTOP_TARGETS,
  type DesktopTarget,
} from './constants';

export function chosenTarget(): DesktopTarget {
  const index = process.argv.indexOf('--target');
  const name =
    index >= 0
      ? process.argv[index + 1]
      : `${process.platform}-${process.arch}`;
  const target = DESKTOP_TARGETS.find((entry) => entry.name === name);
  if (!target)
    throw new Error(
      `Unsupported desktop target ${name}; use one of ${DESKTOP_TARGETS.map((entry) => entry.name).join(', ')}.`,
    );
  return target;
}

export const appName = (target: DesktopTarget) =>
  target.platform === 'darwin'
    ? DESKTOP_PACKAGE.name
    : DESKTOP_PACKAGE.executable;

export const packagedApp = (packages: string, target: DesktopTarget) =>
  join(packages, `${appName(target)}-${target.platform}-${target.arch}`);

export const packagedBinary = (packaged: string, target: DesktopTarget) =>
  target.platform === 'darwin'
    ? join(
        packaged,
        `${DESKTOP_PACKAGE.name}.app`,
        'Contents',
        'MacOS',
        DESKTOP_PACKAGE.executable,
      )
    : join(
        packaged,
        `${DESKTOP_PACKAGE.executable}${target.platform === 'win32' ? '.exe' : ''}`,
      );

export const packagedImage = (packages: string, target: DesktopTarget) =>
  `${packagedApp(packages, target)}.dmg`;
