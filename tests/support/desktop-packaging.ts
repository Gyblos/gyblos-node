// Runs the public packaging entry with synthetic assets and a fake Electron packager.
// Real archive commands exercise replacement; no app, network, wallet or operator home is opened.
import { execFile } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export type PackageTarget = 'darwin-arm64' | 'linux-x64';

export async function syntheticDesktopPackaging(root: string) {
  const sdk = join(root, 'sdk');
  const binding = join(root, 'binding');
  await mkdir(sdk);
  await mkdir(binding);
  await writeFile(join(sdk, 'index.cjs'), 'module.exports = {};');
  await writeFile(
    join(binding, 'package.json'),
    '{"name":"synthetic-binding"}',
  );
  await writeFile(
    join(binding, 'synthetic.node'),
    'synthetic-unloaded-binding',
  );
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      version: '0.1.0',
      devDependencies: { electron: '45.0.0' },
    }),
  );
  const renderer = join(root, 'dist/renderer');
  await mkdir(renderer, { recursive: true });
  for (const name of [
    'main.cjs',
    'preload.cjs',
    'worker.cjs',
    'node-worker.cjs',
    'buyer-service.cjs',
  ])
    await writeFile(join(root, 'dist', name), 'module.exports = {};');
  await mkdir(join(root, 'resources'));
  await writeFile(join(root, 'resources/gyblos.png'), 'synthetic-icon');
  const tools = join(root, 'tools');
  await mkdir(tools);
  await writeFile(
    join(tools, 'dpkg-deb'),
    '#!/bin/sh\n[ "$1" = --version ] && exit 0\nprintf synthetic-deb > "$4"\n',
  );
  await chmod(join(tools, 'dpkg-deb'), 0o755);
  const fake = join(root, 'packager.mjs');
  const packagerLoaded = join(root, 'packager-loaded');
  const packagerOptions = join(root, 'packager-options.json');
  const signingLog = join(root, 'signing.log');
  const fusesLog = join(root, 'fuses.log');
  await writeFile(
    fake,
    `import {cp,mkdir,rm,writeFile} from 'node:fs/promises';
    import {join} from 'node:path';
    await writeFile(${JSON.stringify(packagerLoaded)},'');
    export async function packager(options) {
      await writeFile(${JSON.stringify(packagerOptions)},JSON.stringify({asar:options.asar}));
      const out=join(options.out,options.name+'-'+options.platform+'-'+options.arch);
      await rm(out,{recursive:true,force:true});
      await mkdir(join(out,'resources'),{recursive:true});
      await writeFile(join(out,'LICENSE'),'Electron license');
      await writeFile(join(out,'LICENSES.chromium.html'),'Chromium notices');
      await cp(options.dir,join(out,'resources/app'),{recursive:true});
      if(options.platform==='darwin'){
        await mkdir(join(out,options.name+'.app/Contents/MacOS'),{recursive:true});
        await writeFile(join(out,options.name+'.app/Contents/MacOS',options.executableName),'synthetic-mac-executable');
      } else await writeFile(join(out,options.executableName),'synthetic-executable');
      return [out];
    }`,
  );
  const osxSign = join(root, 'osx-sign.mjs');
  await writeFile(
    osxSign,
    `import {appendFile} from 'node:fs/promises';
    export async function sign(options) {
      const record={...options,optionsForFile:options.optionsForFile('synthetic')};
      await appendFile(${JSON.stringify(signingLog)},'sign '+JSON.stringify(record)+'\\n');
    }`,
  );
  const notarize = join(root, 'notarize.mjs');
  await writeFile(
    notarize,
    `import {appendFile} from 'node:fs/promises';
    export async function notarize(options) {
      await appendFile(${JSON.stringify(signingLog)},'notarize '+JSON.stringify(options)+'\\n');
    }`,
  );
  const fuses = join(root, 'fuses.mjs');
  await writeFile(
    fuses,
    `import {appendFile} from 'node:fs/promises';
    export const FuseV1Options={RunAsNode:0,EnableCookieEncryption:1,EnableNodeOptionsEnvironmentVariable:2,EnableNodeCliInspectArguments:3,EnableEmbeddedAsarIntegrityValidation:4,OnlyLoadAppFromAsar:5,LoadBrowserProcessSpecificV8Snapshot:6,GrantFileProtocolExtraPrivileges:7,WasmTrapHandlers:8};
    export const FuseVersion={V1:'1'};
    export async function flipFuses(binary,config){
      await appendFile(${JSON.stringify(fusesLog)},JSON.stringify({binary,config})+'\\n');
      return 0;
    }`,
  );
  const hook = join(root, 'hooks.mjs');
  await writeFile(
    hook,
    `import {registerHooks} from 'node:module';
    import {pathToFileURL} from 'node:url';
    const files=${JSON.stringify({
      '@electron/packager': fake,
      '@electron/fuses': fuses,
      '@electron/osx-sign': osxSign,
      '@electron/notarize': notarize,
      '@number0/iroh': join(sdk, 'index.cjs'),
      '@number0/iroh-linux-x64-gnu/package.json': join(binding, 'package.json'),
      '@number0/iroh-darwin-arm64/package.json': join(binding, 'package.json'),
    })};
    registerHooks({resolve(name,context,next){
      if(files[name])return {url:pathToFileURL(files[name]).href,shortCircuit:true};
      return next(name,context);
    }});`,
  );
  const script = async (
    name: string,
    args: string[],
    env: Record<string, string>,
    target: PackageTarget,
  ) => {
    await run(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        '--import',
        hook,
        new URL(`../../apps/desktop/scripts/${name}.ts`, import.meta.url)
          .pathname,
        '--target',
        target,
        ...args,
      ],
      {
        cwd: root,
        timeout: 30_000,
        env: {
          PATH: `${tools}${delimiter}${process.env.PATH ?? ''}`,
          HOME: root,
          TMPDIR: root,
          GYBLOS_HOME: join(root, 'home'),
          ...env,
        },
      },
    );
  };
  return {
    renderer,
    linuxArchive: join(
      root,
      'dist/release/gyblos-desktop-0.1.0-linux-x64.tar.gz',
    ),
    packagerLoaded,
    packagerOptions,
    signingLog,
    fusesLog,
    build: (target: PackageTarget, env: Record<string, string> = {}) =>
      script('package', [], env, target),
    archiveOnly: (target: PackageTarget, env: Record<string, string> = {}) =>
      script('package', ['--archive-only'], env, target),
    sign: (env: Record<string, string>) =>
      script('sign', [], env, 'darwin-arm64'),
  };
}

export async function fakeMacTools(bin: string, log: string) {
  const logged = (tool: string, body = '') =>
    `#!/bin/sh\nprintf '${tool} %s\\n' "$*" >> '${log}'\n${body}`;
  const tools: Record<string, string> = {
    codesign: logged('codesign'),
    spctl: logged('spctl'),
    xcrun: logged('xcrun'),
    ditto: logged('ditto', 'cp -R "$1" "$2"\n'),
    hdiutil: logged(
      'hdiutil',
      'while [ "$#" -gt 1 ]; do [ "$1" = -srcfolder ] && source=$2; shift; done\n(cd "$source" && find . | sort && readlink Applications) > "$1"\n',
    ),
  };
  await mkdir(bin, { recursive: true });
  for (const [tool, body] of Object.entries(tools)) {
    await writeFile(join(bin, tool), body);
    await chmod(join(bin, tool), 0o755);
  }
}

export const listTarball = async (path: string) =>
  (await run('tar', ['-tzf', path])).stdout;
