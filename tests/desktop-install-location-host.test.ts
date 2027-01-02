import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { after, before, test, type TestContext } from 'node:test';

import { INSTALL_LOCATION } from '@gyblos/desktop/constants';
import { DESKTOP_X402 } from '@gyblos/desktop/x402-model';

type Handler = (event: { senderFrame: unknown }, ...args: unknown[]) => unknown;
type HostWindow = Parameters<
  typeof import('@gyblos/desktop/install-location-host').registerInstallLocation
>[0];
type InstallBridge = {
  prompt(): Promise<unknown>;
  run(action: unknown): Promise<boolean>;
  dismiss(): Promise<void>;
};

const mainFrame = {};
const handlers = new Map<string, Handler>();
const renderer = new EventEmitter();
const exposed = new Map<string, unknown>();
const call = async (
  channel: string,
  senderFrame: unknown,
  ...args: unknown[]
) => {
  const handler = handlers.get(channel);
  if (!handler) throw new Error('No handler for ' + channel);
  return handler({ senderFrame }, ...args);
};
const electron = {
  app: { isPackaged: false, getVersion: () => '0.0.0' },
  ipcMain: {
    handle: (channel: string, handler: Handler) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  },
  shell: {},
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => exposed.set(name, api),
  },
  ipcRenderer: {
    invoke: (channel: string, ...args: unknown[]) =>
      call(channel, mainFrame, ...args),
    on: renderer.on.bind(renderer),
    removeListener: renderer.removeListener.bind(renderer),
  },
};
Object.assign(globalThis, { syntheticElectron: electron });
const hooks = registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'electron'
      ? {
          url:
            'data:text/javascript,' +
            encodeURIComponent(
              `export const { ${Object.keys(electron).join(', ')} } = globalThis.syntheticElectron;`,
            ),
          shortCircuit: true,
        }
      : next(specifier, context),
});
before(() => import('@gyblos/desktop/preload'));
after(() => hooks.deregister());

const CHANNELS = [
  INSTALL_LOCATION.PROMPT_CHANNEL,
  INSTALL_LOCATION.DISMISS_CHANNEL,
  INSTALL_LOCATION.RUN_CHANNEL,
];

async function registered() {
  const { registerInstallLocation } =
    await import('@gyblos/desktop/install-location-host');
  const closed = new AbortController();
  const window = { webContents: { mainFrame } } as unknown as HostWindow;
  registerInstallLocation(window, closed.signal, undefined);
  return closed;
}

void test('only the main frame can use the install channels, and they close with the window', async () => {
  const closed = await registered();
  const { MOVE } = INSTALL_LOCATION.ACTION;
  assert.deepEqual([...handlers.keys()].sort(), [...CHANNELS].sort());
  for (const channel of CHANNELS)
    for (const frame of [{}, null])
      await assert.rejects(call(channel, frame, MOVE), {
        message: 'Unsupported install request.',
      });
  assert.equal(
    await call(INSTALL_LOCATION.RUN_CHANNEL, mainFrame, MOVE),
    false,
  );
  closed.abort();
  assert.equal(handlers.size, 0);
});

void test('the install bridge of the window reaches the handlers of the host', async () => {
  const closed = await registered();
  const bridge = exposed.get('desktopInstall') as InstallBridge;
  assert.equal(await bridge.prompt(), null);
  assert.equal(await bridge.run(INSTALL_LOCATION.ACTION.MOVE), false);
  await bridge.dismiss();
  closed.abort();
  await assert.rejects(bridge.dismiss(), { message: /^No handler for / });
});

function runFromDiskImage(t: TestContext) {
  const { platform, execPath } = process;
  t.after(() => {
    electron.app.isPackaged = false;
    Object.defineProperty(process, 'platform', { value: platform });
    process.execPath = execPath;
  });
  electron.app.isPackaged = true;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  process.execPath = '/Volumes/Gyblos/Gyblos.app/Contents/MacOS/Gyblos';
}

void test('a dismissed install prompt stays away until the app starts again', async (t) => {
  runFromDiskImage(t);
  const bridge = exposed.get('desktopInstall') as InstallBridge;
  const first = await registered();
  assert.notEqual(await bridge.prompt(), null);
  await bridge.dismiss();
  assert.equal(await bridge.prompt(), null);
  first.abort();
  const restarted = await registered();
  assert.notEqual(await bridge.prompt(), null);
  restarted.abort();
});

void test('the window hears that the payer changed until it stops listening', () => {
  const bridge = exposed.get('desktopX402') as {
    onPayer(listener: () => void): () => void;
  };
  let heard = 0;
  const stop = bridge.onPayer(() => heard++);
  renderer.emit(DESKTOP_X402.PAYER_CHANNEL, {});
  assert.equal(heard, 1);
  stop();
  renderer.emit(DESKTOP_X402.PAYER_CHANNEL, {});
  assert.equal(heard, 1);
});
