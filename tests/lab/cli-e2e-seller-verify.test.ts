import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  cliE2eAccepted,
  cliE2eOneLine,
  cliE2eRefused,
} from '../support/cli-e2e-document';
import {
  cliE2eSellerAccount,
  type CliE2eSellerAccount,
} from '../support/cli-e2e-seller-account';

const CASE = { timeout: CLI_E2E.caseMs };
const POSIX_CASE = {
  ...CASE,
  skip: process.platform === 'win32' && 'the synthetic gh is a shell script',
};
const ACCOUNT = 'octo-cat';
const GIST = '0123456789abcdef0123456789abcdef';
const OTHER_GIST = 'fedcba9876543210fedc';
const url = (gist: string, account = ACCOUNT) =>
  `https://gist.github.com/${account}/${gist}`;
const VERIFY = ['seller', 'verify', 'github'];

const proof = (text: string) => /^gyblos-node=[0-9a-f]{64}$/m.exec(text)?.[0];

async function listed(seller: CliE2eSellerAccount) {
  seller.rpc.fund();
  const registered = await seller.run(['seller', 'register'], {
    answers: ['yes'],
  });
  assert.equal(registered.code, 0, registered.stderr);
}

void test(
  'seller verify github prints the text to publish, verifies the gist, shows it and cancels it',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      await listed(seller);
      const { nodeId } = await seller.role();
      const asked = await seller.run(['seller', 'verify', 'github', ACCOUNT]);
      assert.equal(asked.code, 1);
      const line = proof(asked.stdout);
      assert.equal(line, `gyblos-node=${nodeId}`);
      assert.match(asked.stdout, /one file named gyblos-proof\.txt/);
      assert.equal(
        asked.stderr,
        `Then run \`gyblos seller verify github ${ACCOUNT} --gist <gist URL>\`. [VERIFY_NO_GIST]\n`,
      );
      seller.gists.put(ACCOUNT, GIST, `${line}\n`);
      const verified = await seller.run([
        'seller',
        'verify',
        'github',
        ACCOUNT,
        '--gist',
        url(GIST),
      ]);
      assert.equal(verified.code, 0, verified.stderr);
      assert.match(
        verified.stdout,
        new RegExp(
          `^Verified: GitHub account ${ACCOUNT} is linked to seller ${nodeId}\\.$`,
          'm',
        ),
      );
      const again = await seller.run([...VERIFY, 'Octo-Cat']);
      assert.equal(again.code, 0, again.stderr);
      assert.match(again.stdout, /^Already verified: /);
      const shown = await seller.run([...VERIFY, '--status']);
      assert.equal(shown.code, 0, shown.stderr);
      assert.match(shown.stdout, /^ {2}account {3}octo-cat$/m);
      assert.match(shown.stdout, /^ {2}state {5}verified$/m);
      const status = JSON.stringify(
        cliE2eAccepted(await seller.run([...VERIFY, '--status', '--json'])),
      );
      assert.ok(status.includes('"state":"verified"'), status);
      assert.deepEqual(
        cliE2eAccepted(await seller.run([...VERIFY, ACCOUNT, '--json'])),
        {
          nodeId,
          verified: true,
          already: true,
          account: ACCOUNT,
          gist: { account: ACCOUNT, id: GIST },
        },
      );
      const cancelled = await seller.run([...VERIFY, '--cancel']);
      assert.equal(cancelled.code, 0, cancelled.stderr);
      assert.match(
        cancelled.stdout,
        /^Cancelled: the index no longer links this seller to a GitHub account\. /,
      );
      assert.match(
        (await seller.run([...VERIFY, '--status'])).stdout,
        new RegExp(`^No GitHub claim for seller ${nodeId} in `),
      );
      assert.deepEqual(
        cliE2eAccepted(await seller.run([...VERIFY, '--cancel', '--json'])),
        { nodeId, cancelled: true },
      );
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller verify github says what is wrong with the gist and links nothing',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      await listed(seller);
      const attempt = (gist: string, account = ACCOUNT) =>
        seller.run([...VERIFY, account, '--gist', gist]);
      for (const [gist, account, code] of [
        ['https://example.com/x', ACCOUNT, 'VERIFY_GIST_INVALID'],
        [url(GIST, 'someone'), ACCOUNT, 'VERIFY_GIST_OWNER_MISMATCH'],
        [GIST, 'not a name', 'VERIFY_ACCOUNT_INVALID'],
        [url(GIST), ACCOUNT, 'VERIFY_GIST_NOT_FOUND'],
      ] as const) {
        cliE2eOneLine(
          await attempt(gist, account),
          new RegExp(`\\[${code}\\]$`, 'm'),
        );
        const document = cliE2eRefused(
          await seller.run([...VERIFY, account, '--gist', gist, '--json']),
          { code: refusalOf(code), detail: code },
        );
        assert.equal(typeof document.message, 'string');
      }
      seller.gists.put(ACCOUNT, GIST, 'nothing useful\n', 'notes.txt');
      cliE2eOneLine(
        await attempt(url(GIST)),
        /has no file named gyblos-proof\.txt\. .* \[VERIFY_PROOF_FILE_MISSING\]$/m,
      );
      seller.gists.put(ACCOUNT, GIST, 'gyblos-node=' + '0'.repeat(64) + '\n');
      const wrong = await attempt(url(GIST));
      assert.equal(wrong.code, 1);
      assert.match(wrong.stderr, /does not contain the line$/m);
      assert.equal(
        proof(wrong.stderr.replaceAll(/^ +/gm, '')),
        `gyblos-node=${(await seller.role()).nodeId}`,
      );
      assert.match(wrong.stderr, /\[VERIFY_PROOF_MISSING\]$/m);
      assert.match(
        (await seller.run([...VERIFY, '--status'])).stdout,
        /^No GitHub claim for /,
      );
    } finally {
      await seller.close();
    }
  },
);

const refusalOf = (code: string) =>
  code === 'VERIFY_GIST_NOT_FOUND' ? 'CLI_REMOTE_FAILED' : 'CLI_USAGE';

void test(
  'seller verify github says when the seller is unknown, GitHub or the index is down, or the words are wrong',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      const { nodeId } = await seller.role();
      seller.gists.put(ACCOUNT, GIST, `gyblos-node=${nodeId}\n`);
      const verify = [...VERIFY, ACCOUNT, '--gist', GIST];
      cliE2eOneLine(
        await seller.run(verify),
        /^The index does not know this seller yet\. .* \[DISCOVERY_UNKNOWN_NODE\]$/m,
      );
      await listed(seller);
      seller.gists.available(false);
      cliE2eOneLine(
        await seller.run(verify),
        /^Not verified yet: the index could not reach GitHub\. .* \[VERIFY_NOT_VERIFIED\]$/m,
      );
      await seller.writeConfig(
        seller.configText.replace(seller.index.baseUrl, seller.unreachable),
      );
      for (const args of [
        verify,
        [...VERIFY, '--status'],
        [...VERIFY, '--cancel'],
      ]) {
        cliE2eOneLine(
          await seller.run(args),
          'The index could not answer. Run the same command again in a few minutes. [DISCOVERY_NETWORK_FAILED]',
        );
        cliE2eRefused(await seller.run([...args, '--json']), {
          code: 'CLI_REMOTE_FAILED',
          detail: 'DISCOVERY_NETWORK_FAILED',
        });
      }
      for (const args of [
        ['seller', 'verify'],
        VERIFY,
        ['seller', 'verify', 'gitlab', ACCOUNT],
        [...VERIFY, ACCOUNT, 'extra'],
        [...VERIFY, '--status', '--cancel'],
        [...VERIFY, '--status', '--gist', GIST],
        [...VERIFY, ACCOUNT, '--gist'],
        [...VERIFY, ACCOUNT, '--force'],
      ]) {
        const refused = await seller.run(args);
        assert.equal(refused.code, 1);
        assert.match(
          refused.stderr,
          /^Usage: gyblos seller verify github <user> \[--gist <url\|id>\]$/m,
        );
        cliE2eRefused(await seller.run([...args, '--json']), {
          code: 'CLI_USAGE',
        });
      }
    } finally {
      await seller.close();
    }
  },
);

const GH = `#!/bin/sh
case "$1 $2" in
  "api user") echo "$SYNTHETIC_GH_LOGIN" ;;
  "gist list") : ;;
  "gist create")
    for file; do :; done
    while IFS= read -r line; do echo "$line"; done < "$file" > "$HOME/created-gist"
    echo "https://gist.github.com/$SYNTHETIC_GH_LOGIN/${OTHER_GIST}" ;;
  *) exit 1 ;;
esac
`;

void test(
  'seller verify github makes the gist with gh only when gh is signed in as that account',
  POSIX_CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      await listed(seller);
      const { nodeId } = await seller.role();
      await seller.program('gh', GH);
      const other = await seller.run([...VERIFY, ACCOUNT], {
        env: { SYNTHETIC_GH_LOGIN: 'someone' },
      });
      assert.equal(other.code, 1);
      assert.match(
        other.stdout,
        /^The GitHub CLI is signed in as someone, not octo-cat, so it is not used\.$/m,
      );
      assert.match(other.stderr, /\[VERIFY_NO_GIST\]$/m);
      seller.gists.put(ACCOUNT, OTHER_GIST, `gyblos-node=${nodeId}\n`);
      const made = await seller.run([...VERIFY, ACCOUNT], {
        env: { SYNTHETIC_GH_LOGIN: ACCOUNT },
      });
      assert.equal(made.code, 0, made.stderr);
      assert.match(
        made.stdout,
        /^Creating a gist as octo-cat with the GitHub CLI\.\.\.$/m,
      );
      assert.match(made.stdout, /^Verified: /m);
      assert.equal(
        proof(await seller.file('created-gist')),
        `gyblos-node=${nodeId}`,
      );
    } finally {
      await seller.close();
    }
  },
);
