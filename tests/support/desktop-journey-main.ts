import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  safeStorage,
  session,
  shell,
  utilityProcess,
} from 'electron';

import { cliE2eNow } from './cli-e2e-clock';
import {
  JOURNEY_COMMANDS as C,
  JOURNEY_ENV,
  JOURNEY_TIMES,
  type JourneyCommand,
  type JourneyDialogAnswer,
  type JourneyState,
} from './desktop-journey-constants';
import { journeyFetch, journeyRoutes } from './desktop-journey-fetch';

const BUYER_SERVICE = 'buyer-service.cjs';
const PREFIX = Buffer.from(process.platform === 'linux' ? 'v11' : 'v10');
const IV = Buffer.alloc(16, 32);
const PATHS = [
  'home',
  'appData',
  'userData',
  'sessionData',
  'temp',
  'desktop',
  'documents',
  'downloads',
  'music',
  'pictures',
  'videos',
  'logs',
  'crashDumps',
] as const;

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

const root = realpathSync(required(JOURNEY_ENV.root));
const dist = required(JOURNEY_ENV.dist);
const inside = (path: string) => path === root || path.startsWith(root + sep);
const seen: JourneyState = {
  windows: [],
  shows: 0,
  dialogs: [],
  unexpected: [],
  opened: [],
  relaunched: false,
  copied: '',
  paths: {},
};
const answers: JourneyDialogAnswer[] = [];
const realNow = Date.now();
Date.now = cliE2eNow(required(JOURNEY_ENV.clock));
const CLOCK_OFFSET = Math.round((Date.now() - realNow) / 1_000) * 1_000;
const RENDERER_CLOCK = `if (!Date.journey) {
  const real = Date.now.bind(Date);
  Date.now = () => real() + ${CLOCK_OFFSET};
  Date.journey = true;
}`;

function isolatePaths() {
  for (const name of PATHS) {
    const path = name === 'home' ? root : join(root, name);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    app.setPath(name, path);
  }
  for (const name of PATHS) {
    const path = app.getPath(name);
    if (!inside(path)) throw new Error(`Path ${name} left the journey home.`);
    seen.paths[name] = path;
  }
  if (!inside(realpathSync(process.env.HOME ?? '/')))
    throw new Error('HOME left the journey home.');
}

function stayHidden() {
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
  app.dock?.hide();
  const quiet = () => {
    seen.shows += 1;
  };
  for (const name of ['show', 'showInactive', 'focus', 'restore'] as const)
    Object.defineProperty(BrowserWindow.prototype, name, { value: quiet });
  app.focus = quiet;
  app.on('web-contents-created', (_event, contents) => {
    contents.debugger.attach();
    void contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {
      enabled: true,
    });
    void contents.debugger
      .sendCommand('Page.addScriptToEvaluateOnNewDocument', {
        source: RENDERER_CLOCK,
      })
      .then(() =>
        contents.debugger.sendCommand('Runtime.evaluate', {
          expression: RENDERER_CLOCK,
        }),
      );
  });
}

function isolateStorage() {
  const file = join(root, 'journey-storage-key');
  if (!existsSync(file)) writeFileSync(file, randomBytes(16), { mode: 0o600 });
  const key = readFileSync(file);
  const encrypt = (value: string) => {
    const cipher = createCipheriv('aes-128-cbc', key, IV);
    return Buffer.concat([
      PREFIX,
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);
  };
  const decrypt = (value: Buffer) => {
    const cipher = createDecipheriv('aes-128-cbc', key, IV);
    return Buffer.concat([
      cipher.update(value.subarray(PREFIX.length)),
      cipher.final(),
    ]).toString('utf8');
  };
  Object.assign(safeStorage, {
    isEncryptionAvailable: () => true,
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: encrypt,
    decryptString: decrypt,
    encryptStringAsync: async (value: string) => encrypt(value),
    decryptStringAsync: async (value: Buffer) => ({
      result: decrypt(value),
      shouldReEncrypt: false,
    }),
  });
}

function isolateDesktop() {
  Object.assign(clipboard, {
    writeText: (value: string) => {
      seen.copied = value;
    },
    readText: () => seen.copied,
    clear: () => {
      seen.copied = '';
    },
  });
  shell.openExternal = async (url) => {
    seen.opened.push(url);
  };
  app.relaunch = () => {
    seen.relaunched = true;
  };
  const next = (title: string) => {
    seen.dialogs.push(title);
    const index = answers.findIndex((answer) => answer.title === title);
    if (index < 0) {
      seen.unexpected.push(title);
      return undefined;
    }
    return answers.splice(index, 1)[0];
  };
  const options = (args: unknown[]): Electron.MessageBoxOptions =>
    args.at(-1) as Electron.MessageBoxOptions;
  Object.assign(dialog, {
    showErrorBox: (title: string) => {
      next(title);
    },
    showMessageBox: async (...args: unknown[]) => {
      const { title = '', buttons = [], cancelId = 0 } = options(args);
      const button = next(title)?.button;
      const response = button === undefined ? -1 : buttons.indexOf(button);
      return { response: response < 0 ? cancelId : response };
    },
    showOpenDialog: async (...args: unknown[]) => {
      const path = next(options(args).title ?? '')?.path;
      return { canceled: !path, filePaths: path ? [path] : [] };
    },
    showSaveDialog: async (...args: unknown[]) => {
      const path = next(options(args).title ?? '')?.path;
      return { canceled: !path, filePath: path ?? '' };
    },
  });
}

function isolateNetwork() {
  const local = journeyFetch(journeyRoutes(), globalThis.fetch);
  globalThis.fetch = local;
  const partition = session.fromPartition.bind(session);
  session.fromPartition = (name, settings) =>
    Object.assign(partition(name, settings), {
      fetch: (input: string | Request, init?: RequestInit) =>
        local(input, init),
    });
  const fork = utilityProcess.fork.bind(utilityProcess);
  const journeyValues = Object.fromEntries(
    Object.values(JOURNEY_ENV).map((name) => [name, process.env[name]]),
  );
  utilityProcess.fork = (path, args, settings) =>
    basename(path) === BUYER_SERVICE
      ? fork(join(__dirname, BUYER_SERVICE), args, {
          ...settings,
          env: {
            ...settings?.env,
            HOME: root,
            TMPDIR: process.env.TMPDIR,
            ...journeyValues,
          },
        })
      : fork(path, args, settings);
}

function mainWindow() {
  const window = BrowserWindow.getAllWindows().find(
    (item) => !item.webContents.getURL().includes('?'),
  );
  if (!window) throw new Error('The app has no main window.');
  return window;
}

async function holdEnter(contents: Electron.WebContents, ms: number) {
  const down = (modifiers: 'isautorepeat'[]) => {
    contents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers });
    contents.sendInputEvent({ type: 'char', keyCode: '\u000d', modifiers });
  };
  down([]);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await delay(JOURNEY_TIMES.repeatMs);
    down(['isautorepeat']);
  }
  contents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  return true;
}

async function perform(command: JourneyCommand): Promise<unknown> {
  if (command.kind === C.QUIT) {
    app.quit();
    return true;
  }
  if (command.kind === C.ANSWER_DIALOG) {
    answers.push(command.answer);
    return true;
  }
  if (command.kind === C.STATE)
    return {
      ...seen,
      windows: BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(),
        focused: window.isFocused(),
        url: window.webContents.getURL(),
        loading: window.webContents.isLoading(),
      })),
    };
  const { webContents } = mainWindow();
  switch (command.kind) {
    case C.EVALUATE:
      return webContents.executeJavaScript(command.code, true);
    case C.TYPE:
      return webContents.insertText(command.text);
    case C.KEY:
      webContents.sendInputEvent({
        type: 'keyDown',
        keyCode: command.key,
        ...(command.command && { modifiers: ['meta'] }),
      });
      if (command.key === 'Enter')
        webContents.sendInputEvent({ type: 'char', keyCode: '\u000d' });
      webContents.sendInputEvent({ type: 'keyUp', keyCode: command.key });
      return true;
    case C.HOLD_ENTER:
      return holdEnter(webContents, command.ms);
    case C.MOVE:
      return webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: command.x,
        y: command.y,
      });
    case C.CLICK: {
      const at = { x: command.x, y: command.y };
      webContents.sendInputEvent({ type: 'mouseMove', ...at });
      for (const type of ['mouseDown', 'mouseUp'] as const)
        webContents.sendInputEvent({
          type,
          button: 'left',
          clickCount: 1,
          ...at,
        });
      return true;
    }
    case C.RESIZE:
      mainWindow().setContentSize(command.width, command.height);
      return true;
    case C.CAPTURE: {
      const image = await webContents.capturePage(undefined, {
        stayHidden: true,
      });
      writeFileSync(command.path, image.toPNG());
      return image.getSize();
    }
  }
}

function listen() {
  process.on('message', (input: { id: number; command: JourneyCommand }) => {
    void perform(input.command).then(
      (result) => process.send?.({ id: input.id, result }),
      (error: unknown) =>
        process.send?.({ id: input.id, error: String(error) }),
    );
  });
  process.on('disconnect', () => app.exit(1));
}

isolatePaths();
stayHidden();
isolateStorage();
isolateDesktop();
isolateNetwork();
listen();
require(join(dist, 'main.cjs'));
