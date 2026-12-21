// Packages one desktop release target from built public assets and its pinned native binding.
// No operational homes or source folders enter the archive. macOS sealing requires a macOS host.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';

import { DESKTOP_PACKAGE } from './constants';
import { stageDesktopAssets } from './package-assets';
import { macDiskImage } from './package-image';
import {
  appName,
  chosenTarget,
  packagedApp,
  packagedBinary,
  packagedImage,
} from './package-target';

// A release version from the tag (without the leading v), else the app's own version.
function releaseVersion(own: string) {
  const version = process.env.GYBLOS_RELEASE_VERSION || own;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(version))
    throw new Error('GYBLOS_RELEASE_VERSION must be a semantic version.');
  return version;
}

function hasDpkgDeb() {
  try {
    execFileSync('dpkg-deb', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const require = createRequire(import.meta.url);
const target = chosenTarget();
// The .app must be sealed again after packaging renames it, or macOS reports it as damaged; codesign
// exists only on macOS.
if (target.platform === 'darwin' && process.platform !== 'darwin')
  throw new Error('Package darwin targets on macOS, where codesign exists.');
const manifest: { version: string; devDependencies: { electron: string } } =
  JSON.parse(await readFile('package.json', 'utf8'));
const version = releaseVersion(manifest.version);
const archiveOnly = process.argv.includes('--archive-only');
const packages = resolve('dist/packages');
const release = resolve('dist/release');
await mkdir(release, { recursive: true });

async function packageApp() {
  const stage = resolve('dist/stage');
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  await stageDesktopAssets('dist', stage);
  await writeFile(
    join(stage, 'package.json'),
    JSON.stringify({
      name: DESKTOP_PACKAGE.executable,
      productName: DESKTOP_PACKAGE.name,
      author: DESKTOP_PACKAGE.maintainer,
      version,
      main: 'main.cjs',
    }),
  );
  const sdk = dirname(require.resolve('@number0/iroh'));
  const bindingName = `@number0/iroh-${target.binding}`;
  let binding: string;
  try {
    binding = dirname(
      require.resolve(`${bindingName}/package.json`, { paths: [sdk] }),
    );
  } catch {
    throw new Error(
      `${bindingName} is not installed; install with pnpm supportedArchitectures covering ${target.name}.`,
    );
  }
  await mkdir(join(stage, 'node_modules/@number0'), { recursive: true });
  await cp(sdk, join(stage, 'node_modules/@number0/iroh'), {
    recursive: true,
    dereference: true,
  });
  await cp(binding, join(stage, 'node_modules', bindingName), {
    recursive: true,
    dereference: true,
  });

  const { packager } = await import('@electron/packager');
  const [packaged] = await packager({
    dir: stage,
    out: packages,
    name: appName(target),
    executableName: DESKTOP_PACKAGE.executable,
    appVersion: version,
    platform: target.platform,
    arch: target.arch,
    electronVersion: manifest.devDependencies.electron,
    appBundleId: DESKTOP_PACKAGE.bundleId,
    ...(target.platform !== 'linux'
      ? { icon: resolve('resources/gyblos') }
      : {}),
    asar: { unpack: '**/node_modules/@number0/**/*.node' },
    overwrite: true,
    prune: false,
  });
  if (!packaged) throw new Error('Electron packager produced no package.');
  const { applyDesktopFuses } = await import('./fuses');
  await applyDesktopFuses(packagedBinary(packaged, target));
  return packaged;
}

const packaged = archiveOnly
  ? packagedApp(packages, target)
  : await packageApp();
const signedImage = packagedImage(packages, target);
if (!archiveOnly) await rm(signedImage, { force: true });
const app = join(packaged, `${DESKTOP_PACKAGE.name}.app`);
if (target.platform === 'darwin') {
  if (!archiveOnly) {
    const resources = join(app, 'Contents/Resources');
    await mkdir(resources, { recursive: true });
    for (const file of ['LICENSE', 'LICENSES.chromium.html'])
      await copyFile(join(packaged, file), join(resources, file));
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], {
      stdio: 'inherit',
    });
  }
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], {
    stdio: 'inherit',
  });
}

const base = `gyblos-desktop-${version}-${target.name}`;
const versionless = `gyblos-desktop-${target.name}`;
const outputs: string[] = [];
const run = (command: string, args: string[], cwd: string) =>
  execFileSync(command, args, { cwd, stdio: 'inherit' });

// A minimal .deb: the app in /opt/Gyblos, a launcher in /usr/bin and a menu entry. chrome-sandbox must be
// setuid root for Electron's sandbox where unprivileged user namespaces are restricted (Ubuntu 24.04).
async function debian(app: string) {
  const root = resolve('dist/deb', base);
  await rm(root, { recursive: true, force: true });
  const installed = join(root, 'opt', DESKTOP_PACKAGE.name);
  await mkdir(dirname(installed), { recursive: true });
  await cp(app, installed, { recursive: true, verbatimSymlinks: true });
  // The packager builds in a private temporary folder (0700); installed for everyone, the app must be
  // readable and traversable by every user, and writable by root only.
  run('chmod', ['-R', 'u+rwX,go+rX,go-w', installed], packages);
  await mkdir(join(root, 'usr/bin'), { recursive: true });
  await symlink(
    `/opt/${DESKTOP_PACKAGE.name}/${DESKTOP_PACKAGE.executable}`,
    join(root, 'usr/bin', DESKTOP_PACKAGE.executable),
  );
  await mkdir(join(root, 'usr/share/applications'), { recursive: true });
  await writeFile(
    join(
      root,
      'usr/share/applications',
      `${DESKTOP_PACKAGE.executable}.desktop`,
    ),
    [
      '[Desktop Entry]',
      `Name=${DESKTOP_PACKAGE.name}`,
      'Comment=Use AI models served by people on the Gyblos network',
      `Exec=${DESKTOP_PACKAGE.executable} %U`,
      `Icon=${DESKTOP_PACKAGE.executable}`,
      'Type=Application',
      'Categories=Utility;',
      '',
    ].join('\n'),
  );
  const icons = join(root, 'usr/share/icons/hicolor/512x512/apps');
  await mkdir(icons, { recursive: true });
  await cp(
    resolve('resources/gyblos.png'),
    join(icons, `${DESKTOP_PACKAGE.executable}.png`),
  );
  await mkdir(join(root, 'DEBIAN'), { recursive: true });
  await writeFile(
    join(root, 'DEBIAN/control'),
    [
      `Package: ${DESKTOP_PACKAGE.executable}`,
      // Debian sorts ~ first, so 0.1.0~beta.11 comes before 0.1.0.
      `Version: ${version.replace('-', '~')}`,
      'Architecture: amd64',
      `Maintainer: ${DESKTOP_PACKAGE.maintainer}`,
      'Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libxss1, libasound2 | libasound2t64, libgbm1',
      'Section: utils',
      'Priority: optional',
      `Description: ${DESKTOP_PACKAGE.name} desktop app`,
      ' Use AI models served by people on the Gyblos network.',
      '',
    ].join('\n'),
  );
  const postinst = join(root, 'DEBIAN/postinst');
  await writeFile(
    postinst,
    `#!/bin/sh\nset -e\nchown root:root /opt/${DESKTOP_PACKAGE.name}/chrome-sandbox\nchmod 4755 /opt/${DESKTOP_PACKAGE.name}/chrome-sandbox\n`,
  );
  await chmod(postinst, DESKTOP_PACKAGE.scriptMode);
  const output = join(release, `${base}.deb`);
  run('dpkg-deb', ['--root-owner-group', '--build', root, output], packages);
  return output;
}

if (target.platform === 'linux') {
  const archive = join(release, `${base}.tar.gz`);
  run('tar', ['-czf', archive, basename(packaged)], dirname(packaged));
  outputs.push(archive);
  if (hasDpkgDeb()) outputs.push(await debian(packaged));
} else {
  const archive = join(release, `${base}.zip`);
  const temporary = await mkdtemp(join(release, '.zip-'));
  try {
    const staged = join(temporary, 'package.zip');
    run('zip', ['-qry', staged, basename(packaged)], dirname(packaged));
    await rename(staged, archive);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  outputs.push(archive);
}
if (target.platform === 'darwin') {
  const image = join(release, `${base}.dmg`);
  if (existsSync(signedImage)) await copyFile(signedImage, image);
  else await macDiskImage(app, image);
  outputs.push(image);
}
for (const output of [...outputs]) {
  const copy = join(release, versionless + basename(output).slice(base.length));
  await copyFile(output, copy);
  outputs.push(copy);
}
for (const output of outputs) {
  const digest = createHash('sha256')
    .update(await readFile(output))
    .digest('hex');
  await writeFile(`${output}.sha256`, `${digest}  ${basename(output)}\n`);
  process.stdout.write(`${output}\n`);
}
