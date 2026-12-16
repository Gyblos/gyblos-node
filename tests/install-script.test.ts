// install.sh against a fake `docker` (and, when given, a fake `cosign`) that records its arguments: the
// files it writes (the repository's compose file and Docker example, with the published image), the
// private seller.env, the order of the setup commands, kept files and a moved Gyblos image on a rerun,
// the release signature check, and that the relay token is never printed. Also the guards of
// Offline; the image itself is a manual check (release-image.test.ts covers the release script).
import assert from 'node:assert/strict';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC } from '@gyblos/config';

import { harness, IMAGE } from './support/install-harness';
import { FAKE_SECRET, REPOSITORY_ROOT } from './support/node-config-fixtures';

const read = (path: string) =>
  readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

void test('installs from the repository compose file and example with the published image', async () => {
  const install = await harness({ network: 'devnet' });
  try {
    const result = install.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET });
    assert.equal(result.status, 0, result.output);
    const compose = read('compose.yaml');
    assert.ok(compose.includes('    build: .\n'));
    assert.ok(compose.includes('    image: gyblos-node:local\n'));
    assert.equal(
      install.file('compose.yaml'),
      compose
        .replace('    build: .\n', '')
        .replace('image: gyblos-node:local', `image: ${IMAGE}`),
    );
    const example = read('examples/seller-docker.toml');
    assert.equal(
      install.file('config.toml'),
      example
        .split('\n')
        .filter((line) => !/^(#:schema|# \(The #:schema)/.test(line))
        .join('\n'),
    );
    assert.equal(
      install.file('seller.env'),
      `GYBLOS_RELAY_TOKEN=${FAKE_SECRET}\n`,
    );
    const mode = (name: string) =>
      statSync(join(install.directory, name)).mode & 0o777;
    assert.equal(mode('seller.env'), 0o600);
    assert.equal(mode('config.toml'), 0o644);
    assert.equal(mode('.'), 0o700);
    assert.ok(!result.output.includes(FAKE_SECRET), 'token printed');
    const model = /^model = "(.+)"$/m.exec(example)?.[1];
    assert.ok(model);
    assert.deepEqual(install.calls(), [
      'volume inspect seller_gyblos',
      'info',
      'compose version --short',
      'compose pull',
      'compose up -d ollama',
      'compose exec -T ollama ollama list',
      `compose exec -T ollama ollama pull ${model}`,
      `compose run --rm seller setup --role seller --mint ${DEVNET_USDC}`,
      'compose run --rm seller tokenizer',
      'compose run --rm seller gyblos doctor',
      'compose up -d --force-recreate seller',
    ]);
  } finally {
    await install.cleanup();
  }
});

void test('a rerun keeps every file, needs no token and recreates the seller', async () => {
  const install = await harness({ network: 'devnet' });
  try {
    assert.equal(install.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET }).status, 0);
    for (const name of ['compose.yaml', 'config.toml', 'seller.env'])
      writeFileSync(join(install.directory, name), `edited ${name}\n`);
    const rerun = install.run();
    assert.equal(rerun.status, 0, rerun.output);
    for (const name of ['compose.yaml', 'config.toml', 'seller.env'])
      assert.equal(install.file(name), `edited ${name}\n`);
    assert.match(rerun.stdout, /Kept existing .*seller\.env/);
    assert.match(rerun.stdout, /GYBLOS_IMAGE is not applied/);
    assert.equal(
      install.calls().at(-1),
      'compose up -d --force-recreate seller',
    );
  } finally {
    await install.cleanup();
  }
});

void test('refuses a token seller.env or the relay could not hold, without writing it', async () => {
  const padding = 'x'.repeat(40);
  for (const token of [
    ...[
      'has space',
      'dollar$x',
      'quote"x',
      "single'x",
      'back\\slash',
      'hash#x',
      'semi;x',
      'pipe|x',
      'amp&x',
      'tilde~x',
      'café',
    ].map((bad) => bad + padding),
    'x'.repeat(31),
    'x'.repeat(513),
    'a2'.repeat(13),
    'gyb_' + 'a'.repeat(43),
  ]) {
    const install = await harness({ network: 'devnet' });
    try {
      const result = install.run({ GYBLOS_RELAY_TOKEN: token });
      assert.equal(result.status, 1, token);
      assert.match(result.stderr, /GYBLOS_RELAY_TOKEN/);
      assert.ok(!result.output.includes(token), token);
      assert.throws(() => install.file('seller.env'), token);
      assert.ok(!install.calls().includes('compose pull'), token);
    } finally {
      await install.cleanup();
    }
  }
});

void test('without a relay token it installs, asking for nothing, with a private seller.env', async () => {
  const install = await harness({ network: 'devnet' });
  try {
    const result = install.run();
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.output, /relay token/i);
    assert.doesNotMatch(install.file('seller.env'), /GYBLOS_RELAY_TOKEN/);
  } finally {
    await install.cleanup();
  }
});

void test('refuses a symbolic link where it would write the token', async () => {
  const install = await harness({ network: 'devnet' });
  try {
    mkdirSync(install.directory, { mode: 0o700 });
    const elsewhere = join(install.root, 'elsewhere');
    writeFileSync(elsewhere, '');
    symlinkSync(elsewhere, join(install.directory, 'seller.env'));
    const result = install.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /symbolic link/);
    assert.equal(readFileSync(elsewhere, 'utf8'), '');
  } finally {
    await install.cleanup();
  }
});

void test('stops before starting the seller when doctor is not ready', async () => {
  const install = await harness({ network: 'devnet' });
  try {
    const result = install.run({
      GYBLOS_RELAY_TOKEN: FAKE_SECRET,
      FAKE_DOCTOR_EXIT: '1',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not ready/);
    assert.ok(
      !install
        .calls()
        .some((call) => call.startsWith('compose up -d --force-recreate')),
    );
  } finally {
    await install.cleanup();
  }
});

void test('refuses Docker Compose older than 2.17 and image references with shell characters', async () => {
  const install = await harness({ network: 'devnet' });
  try {
    for (const version of ['2.16.0', 'v1.29.2', 'garbage']) {
      const result = install.run({
        GYBLOS_RELAY_TOKEN: FAKE_SECRET,
        FAKE_COMPOSE_VERSION: version,
      });
      assert.equal(result.status, 1, version);
      assert.match(result.stderr, /Compose/, version);
    }
    for (const version of ['v2.17.0', '2.29.1-desktop.1'])
      assert.equal(
        install.run({
          GYBLOS_RELAY_TOKEN: FAKE_SECRET,
          FAKE_COMPOSE_VERSION: version,
        }).status,
        0,
        version,
      );
    const bad = install.run({
      GYBLOS_RELAY_TOKEN: FAKE_SECRET,
      GYBLOS_IMAGE: 'x|touch pwned',
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /GYBLOS_IMAGE/);
  } finally {
    await install.cleanup();
  }
});

void test('a rerun moves a Gyblos seller image to this release and keeps any other image', async () => {
  const install = await harness({ network: 'devnet' });
  try {
    assert.equal(install.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET }).status, 0);
    const written = install.file('compose.yaml');
    const next = 'ghcr.io/gyblos/seller:9.9.9@sha256:' + 'a'.repeat(64);
    const moved = install.run({ GYBLOS_IMAGE: next });
    assert.equal(moved.status, 0, moved.output);
    assert.equal(install.file('compose.yaml'), written.replace(IMAGE, next));
    assert.match(moved.stdout, /Updated the seller image/);
    const own = written.replace(IMAGE, 'registry.example/own-build:1');
    writeFileSync(join(install.directory, 'compose.yaml'), own);
    const kept = install.run({ GYBLOS_IMAGE: next });
    assert.equal(kept.status, 0, kept.output);
    assert.equal(install.file('compose.yaml'), own);
    assert.match(kept.stdout, /GYBLOS_IMAGE is not applied/);
    assert.match(kept.stdout, /Not a Gyblos release image/);
  } finally {
    await install.cleanup();
  }
});

void test('with cosign the Gyblos image must carry the release signature before anything is pulled', async () => {
  const signed = await harness({ cosign: true, network: 'devnet' });
  try {
    const result = signed.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET });
    assert.equal(result.status, 0, result.output);
    const [check] = signed.signatureChecks();
    assert.match(
      check ?? '',
      new RegExp(
        `^verify --certificate-identity-regexp \\S+ --certificate-oidc-issuer https://token.actions.githubusercontent.com ${IMAGE}$`,
      ),
    );
    assert.match(result.stdout, /Verified the Gyblos release signature/);
  } finally {
    await signed.cleanup();
  }
  const forged = await harness({ cosign: true, network: 'devnet' });
  try {
    const result = forged.run({
      GYBLOS_RELAY_TOKEN: FAKE_SECRET,
      FAKE_COSIGN_EXIT: '1',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /signature did not verify/);
    assert.ok(!forged.calls().includes('compose pull'));
    assert.deepEqual(
      readdirSync(forged.directory).filter((name) => name.startsWith('.')),
      [],
    );
  } finally {
    await forged.cleanup();
  }
  const unchecked = await harness({ network: 'devnet' });
  try {
    const result = unchecked.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET });
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /cosign is not installed/);
  } finally {
    await unchecked.cleanup();
  }
  const old = await harness({ cosign: true, network: 'devnet' });
  try {
    const result = old.run({
      GYBLOS_RELAY_TOKEN: FAKE_SECRET,
      FAKE_COSIGN_VERSION: '2.6.1',
    });
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /cosign 3 or later is needed/);
    assert.deepEqual(old.signatureChecks(), []);
  } finally {
    await old.cleanup();
  }
});

void test('names Compose files the signature check does not cover', async () => {
  const install = await harness({ cosign: true, network: 'devnet' });
  try {
    assert.equal(install.run({ GYBLOS_RELAY_TOKEN: FAKE_SECRET }).status, 0);
    writeFileSync(join(install.directory, 'compose.override.yaml'), '');
    const result = install.run({ COMPOSE_FILE: 'other.yaml' });
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /compose\.override\.yaml is present/);
    assert.match(result.stdout, /COMPOSE_FILE is set/);
  } finally {
    await install.cleanup();
  }
});

void test('GYBLOS_REQUIRE_SIGNATURE=1 stops before pulling unless the release signature verifies', async () => {
  const strict = {
    GYBLOS_RELAY_TOKEN: FAKE_SECRET,
    GYBLOS_REQUIRE_SIGNATURE: '1',
  };
  const refused = async (
    options: { cosign?: boolean },
    env: Record<string, string>,
    reason: RegExp,
    before?: (directory: string) => void,
  ) => {
    const install = await harness({ ...options, network: 'devnet' });
    try {
      before?.(install.directory);
      const result = install.run({ ...strict, ...env });
      assert.equal(result.status, 1, result.output);
      assert.match(result.stderr, reason);
      assert.match(
        result.stderr,
        /GYBLOS_REQUIRE_SIGNATURE=1 requires a verified/,
      );
      assert.ok(!install.calls().includes('compose pull'));
    } finally {
      await install.cleanup();
    }
  };
  await refused({}, {}, /cosign is not installed/);
  await refused({ cosign: true }, { FAKE_COSIGN_VERSION: '2.4.1' }, /cosign 3/);
  await refused(
    { cosign: true },
    { GYBLOS_IMAGE: 'registry.example/own:1' },
    /Not a Gyblos release image/,
  );
  await refused(
    { cosign: true },
    {},
    /^gyblos install: \.env is present/m,
    (directory) => {
      mkdirSync(directory, { mode: 0o700 });
      writeFileSync(join(directory, '.env'), '');
    },
  );
  const signed = await harness({ cosign: true, network: 'devnet' });
  try {
    const result = signed.run(strict);
    assert.equal(result.status, 0, result.output);
    assert.match(result.stdout, /Verified the Gyblos release signature/);
    const bad = signed.run({ GYBLOS_REQUIRE_SIGNATURE: 'yes' });
    assert.equal(bad.status, 1);
    assert.match(
      bad.stderr,
      /GYBLOS_REQUIRE_SIGNATURE must be 0 or 1 \(unset means 1\)/,
    );
  } finally {
    await signed.cleanup();
  }
});
