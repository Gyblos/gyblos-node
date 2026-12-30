import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC, FILE_MODES } from '@gyblos/config';

import { inHome, setupBuyer } from './support/buyer-home';

const TOKEN = 'gyblos-unit-token-0123456789abcdefghijklmno';

async function captureStdout(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const original = process.stdout.write;
  process.stdout.write = ((text: string) => {
    lines.push(text);
    return true;
  }) as typeof process.stdout.write;
  try {
    await run();
  } finally {
    process.stdout.write = original;
  }
  return lines.join('');
}

const CHALLENGE = 'x-gyblos-buyer-challenge';

const proofOf = (challenge: string) =>
  createHmac('sha256', TOKEN)
    .update(`gyblos-buyer-proof-v1:4031:${challenge}`)
    .digest('base64url');

function stubBuyerFetch(address: string, post: () => Promise<Response>) {
  return async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const challenge = new Headers(init?.headers).get(CHALLENGE);
    if (challenge !== null)
      return new Response(null, {
        status: 204,
        headers: { 'x-gyblos-buyer-proof': proofOf(challenge) },
      });
    if (url.includes('/v1/gyblos/status')) {
      return new Response(
        JSON.stringify({
          version: 2,
          policyId: '123e4567-e89b-42d3-a456-426614174000',
          model: 'synthetic-model',
          maxTokens: 1000,
          maxAtomic: '1000000',
          network: 'devnet',
          mint: DEVNET_USDC,
          payer: address,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return post();
  };
}

async function withStubbedBuyer(
  post: () => Promise<Response>,
  run: (errors: string[]) => Promise<void>,
) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-stub-'));
  const original = globalThis.fetch;
  try {
    const address = await setupBuyer(home, DEVNET_USDC);
    await writeFile(join(home, 'buyer', 'api-token'), TOKEN, {
      mode: FILE_MODES.privateFile,
    });
    globalThis.fetch = stubBuyerFetch(address, post);
    await inHome(home, run);
  } finally {
    globalThis.fetch = original;
    await rm(home, { recursive: true, force: true });
  }
}

void test('keys list fails when no buyer is running', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-'));
  try {
    await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['list']);
      assert.ok(errors.length > 0, 'expected an error on stderr');
      assert.ok(
        errors.join('').includes('No operator token found'),
        `expected the token error in: ${errors.join('')}`,
      );
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys with no subcommand prints usage', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-usage-'));
  try {
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand([]);
      assert.ok(errors.length > 0, 'expected usage on stderr');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys create requires a name', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-create-'));
  try {
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['create']);
      assert.ok(errors.length > 0, 'expected usage on stderr');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys revoke requires an id', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-revoke-'));
  try {
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['revoke']);
      assert.ok(errors.length > 0, 'expected usage on stderr');
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys rejects extra words', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-extra-'));
  try {
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      for (const argv of [
        ['create', 'my', 'key'],
        ['revoke', 'A', 'B'],
        ['list', 'extra'],
      ]) {
        process.exitCode = 0;
        errors.length = 0;
        await keysCommand(argv);
        assert.notEqual(process.exitCode, 0, `expected failure for ${argv}`);
        assert.ok(errors.length > 0, `expected usage for ${argv}`);
      }
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys rejects a bad limit', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-limit-'));
  try {
    await inHome(home, async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      for (const argv of [
        ['create', 'my-key', '--limit', 'abc'],
        ['create', 'my-key', '--limit', '0.0000001'],
        ['create', 'my-key', '--limit'],
      ]) {
        process.exitCode = 0;
        errors.length = 0;
        await keysCommand(argv);
        assert.notEqual(process.exitCode, 0, `expected failure for ${argv}`);
        assert.ok(errors.length > 0, `expected usage for ${argv}`);
      }
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys json usage failure uses the shared envelope', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-json-usage-'));
  try {
    await inHome(home, async () => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      const output = await captureStdout(() =>
        keysCommand(['bogus', '--json']),
      );
      const parsed = JSON.parse(output) as { ok: boolean; code?: string };
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, 'CLI_USAGE');
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys json no-token failure uses the shared envelope', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-keys-json-token-'));
  try {
    await setupBuyer(home, DEVNET_USDC);
    await inHome(home, async () => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      const output = await captureStdout(() => keysCommand(['list', '--json']));
      const parsed = JSON.parse(output) as {
        ok: boolean;
        code?: string;
        message?: string;
      };
      assert.equal(parsed.ok, false);
      assert.equal(parsed.code, 'CLI_REMOTE_FAILED');
      assert.ok(
        parsed.message?.includes('No operator token found'),
        `expected the token error in: ${parsed.message}`,
      );
      assert.notEqual(process.exitCode, 0);
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

void test('keys create reports an unconfirmed creation when the response is lost', async () => {
  await withStubbedBuyer(
    async () => {
      throw new Error('socket hang up');
    },
    async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['create', 'my-key', '--limit', '5']);
      assert.ok(
        errors.join('').includes("Couldn't confirm that the key was created"),
        `expected the unconfirmed warning in: ${errors.join('')}`,
      );
      assert.notEqual(process.exitCode, 0);
    },
  );
});

void test('keys create reports an unconfirmed creation when the buyer answers 5xx', async () => {
  await withStubbedBuyer(
    () => Promise.resolve(new Response('{"error":"boom"}', { status: 500 })),
    async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['create', 'my-key', '--limit', '5']);
      assert.ok(
        errors.join('').includes("Couldn't confirm that the key was created"),
        `expected the unconfirmed warning in: ${errors.join('')}`,
      );
      assert.notEqual(process.exitCode, 0);
    },
  );
});

void test('keys create still reports a definitive rejection on a 4xx reply', async () => {
  await withStubbedBuyer(
    () => Promise.resolve(new Response('{"error":"bad"}', { status: 400 })),
    async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['create', 'my-key', '--limit', '5']);
      assert.ok(
        errors.join('').includes('Could not create key: HTTP 400'),
        `expected the definitive error in: ${errors.join('')}`,
      );
      assert.ok(
        !errors.join('').includes("Couldn't confirm that the key was created"),
        `a 4xx is definitive in: ${errors.join('')}`,
      );
      assert.notEqual(process.exitCode, 0);
    },
  );
});

void test('keys revoke reports an unconfirmed revocation when the response is lost', async () => {
  await withStubbedBuyer(
    async () => {
      throw new Error('socket hang up');
    },
    async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['revoke', 'some-key-id']);
      assert.ok(
        errors
          .join('')
          .includes(
            "Couldn't confirm that the key was revoked. Run `gyblos buyer keys list` to check.",
          ),
        `expected the unconfirmed warning in: ${errors.join('')}`,
      );
      assert.notEqual(process.exitCode, 0);
    },
  );
});

void test('keys revoke reports an unconfirmed revocation when the buyer answers 5xx', async () => {
  await withStubbedBuyer(
    () => Promise.resolve(new Response('{"error":"boom"}', { status: 500 })),
    async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['revoke', 'some-key-id']);
      assert.ok(
        errors
          .join('')
          .includes(
            "Couldn't confirm that the key was revoked. Run `gyblos buyer keys list` to check.",
          ),
        `expected the unconfirmed warning in: ${errors.join('')}`,
      );
      assert.notEqual(process.exitCode, 0);
    },
  );
});

void test('keys revoke still reports a definitive rejection on a 4xx reply', async () => {
  await withStubbedBuyer(
    () => Promise.resolve(new Response('{"error":"gone"}', { status: 404 })),
    async (errors) => {
      const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
      await keysCommand(['revoke', 'some-key-id']);
      assert.ok(
        errors.join('').includes('Could not revoke key: HTTP 404'),
        `expected the definitive error in: ${errors.join('')}`,
      );
      assert.ok(
        !errors.join('').includes("Couldn't confirm that the key was revoked"),
        `a 4xx is definitive in: ${errors.join('')}`,
      );
      assert.notEqual(process.exitCode, 0);
    },
  );
});

for (const { argv, message } of [
  { argv: ['list'], message: 'Could not list keys.' },
  { argv: ['create', 'my-key'], message: 'Could not create key' },
  { argv: ['revoke', 'some-key-id'], message: 'Could not revoke key' },
])
  void test(`keys ${argv[0]} never sends the token to a program that is not the buyer`, async (t) => {
    await withStubbedBuyer(
      () => assert.fail('the key is not sent'),
      async (errors) => {
        const received: string[] = [];
        t.mock.method(
          globalThis,
          'fetch',
          async (_input: unknown, init?: RequestInit) => {
            received.push(JSON.stringify([...new Headers(init?.headers)]));
            return new Response('{}', { status: 200 });
          },
        );
        const { keysCommand } = await import('@gyblos/node-app/buyer-keys-cli');
        await keysCommand(argv);
        assert.equal(received.length, 1);
        assert.ok(!received.join('').includes(TOKEN));
        assert.ok(errors.join('').includes(message));
        assert.ok(errors.join('').includes('Is the buyer running?'));
        assert.notEqual(process.exitCode, 0);
      },
    );
  });
