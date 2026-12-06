import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { DESKTOP_PACKAGE, type DesktopTarget } from './constants';
import { macSigning, windowsSigning } from './package-signing';
import { chosenTarget, packagedApp } from './package-target';

async function signMac(target: DesktopTarget, packaged: string) {
  const signing = macSigning(process.env, '.');
  if (!signing)
    throw new Error(
      `Set GYBLOS_MACOS_SIGN_IDENTITY and the GYBLOS_MACOS_NOTARY_* settings to sign ${target.name}.`,
    );
  const manifest: { devDependencies: { electron: string } } = JSON.parse(
    await readFile('package.json', 'utf8'),
  );
  const app = join(packaged, `${DESKTOP_PACKAGE.name}.app`);
  const { sign } = await import('@electron/osx-sign');
  const { notarize } = await import('@electron/notarize');
  await sign({
    ...signing.osxSign,
    app,
    platform: 'darwin',
    version: manifest.devDependencies.electron,
  });
  await notarize({ appPath: app, ...signing.osxNotarize });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], {
    stdio: 'inherit',
  });
  execFileSync('spctl', ['--assess', '--type', 'execute', app], {
    stdio: 'inherit',
  });
  execFileSync('xcrun', ['stapler', 'validate', app], { stdio: 'inherit' });
}

function signWindows(target: DesktopTarget, packaged: string) {
  const sign = windowsSigning(process.env);
  if (!sign)
    throw new Error(
      `Set the GYBLOS_WINDOWS_SIGN_* settings to sign ${target.name}.`,
    );
  sign(join(packaged, `${DESKTOP_PACKAGE.executable}.exe`));
}

const target = chosenTarget();
const packaged = packagedApp(resolve('dist/packages'), target);
if (target.platform === 'darwin') await signMac(target, packaged);
else if (target.platform === 'win32') signWindows(target, packaged);
else throw new Error(`${target.name} packages are not signed.`);
