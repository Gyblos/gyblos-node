import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { REGISTRATION_STATUS } from '@gyblos/discovery-index/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  cliE2eAccepted,
  cliE2eOneLine,
  cliE2eRefused,
} from '../support/cli-e2e-document';
import {
  withCliE2eSellerAccount as account,
  cliE2eSellerAccount,
} from '../support/cli-e2e-seller-account';
import { until } from '../support/rpc-route';

const CASE = { timeout: CLI_E2E.caseMs };
const YES = { answers: ['yes'] };
const COST = '0.012544640';

void test(
  'seller register pays once after a yes, and running it again pays nothing',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      seller.rpc.fund();
      const first = await seller.run(['seller', 'register'], YES);
      assert.equal(first.code, 0, first.stderr);
      assert.equal(first.stderr, '');
      assert.match(
        first.stdout,
        new RegExp(
          `Estimated registration cost: ${COST} SOL, paid in real SOL on Solana mainnet\\.`,
        ),
      );
      assert.match(
        first.stdout,
        /^Registered: this seller may now publish\.$/m,
      );
      assert.equal(seller.rpc.sent(), 1);
      const again = await seller.run(['seller', 'register'], YES);
      assert.equal(again.code, 0, again.stderr);
      assert.match(
        again.stdout,
        /^Already registered: this seller may publish\.$/m,
      );
      assert.doesNotMatch(again.stdout, /cost|yes\/no/);
      const role = await seller.role();
      assert.deepEqual(
        cliE2eAccepted(await seller.run(['seller', 'register', '--json'])),
        {
          nodeId: role.nodeId,
          owner: role.owner,
          discovery: `${seller.index.origin} <path hidden>`,
          registered: false,
          already: true,
          publishing: true,
          payToDiffers: false,
        },
      );
      assert.equal(seller.rpc.sent(), 1);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller register sends nothing after a no, an empty answer, or without a terminal',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      seller.rpc.fund();
      for (const answer of ['no', '', 'si']) {
        const declined = await seller.run(['seller', 'register'], {
          answers: [answer],
        });
        cliE2eOneLine(
          declined,
          'REGISTER_CANCELLED: nothing was signed or sent; run this again and answer yes to register',
        );
      }
      const missing =
        'DISCOVERY_IDENTITY_NOT_REGISTERED: this seller is not registered on chain yet; run this command in a terminal to register it';
      cliE2eOneLine(await seller.run(['seller', 'register']), missing);
      const document = cliE2eRefused(
        await seller.run(['seller', 'register', '--json']),
        {
          code: 'CLI_REMOTE_FAILED',
          detail: 'DISCOVERY_IDENTITY_NOT_REGISTERED',
        },
      );
      assert.equal(document.message, missing);
      assert.equal(seller.rpc.sent(), 0);
      assert.equal(seller.rpc.state.calls.includes('sendTransaction'), false);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller register without SOL says how much is missing and where to send it, waits, and continues when it arrives',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      const { owner } = await seller.role();
      const waiting = seller.start(['seller', 'register'], YES);
      try {
        await until(
          async () =>
            waiting.stdout().includes('Waiting for it to arrive') ||
            waiting.finished() !== undefined,
          CLI_E2E.stepMs,
        );
        assert.equal(waiting.finished(), undefined, waiting.stderr());
        assert.match(
          waiting.stdout(),
          new RegExp(
            `^The owner ${owner} needs ${COST} more SOL for the estimated ${COST} SOL registration\\.\\n {2}Send SOL to it\\.$`,
            'm',
          ),
        );
        assert.equal(seller.rpc.sent(), 0);
        seller.rpc.fund();
        const outcome = await waiting.exited;
        assert.equal(outcome.code, 0, outcome.stderr);
        assert.match(
          outcome.stdout,
          /^SOL received; continuing the registration\.$/m,
        );
        assert.match(outcome.stdout, /^Registered: /m);
        assert.equal(seller.rpc.sent(), 1);
      } finally {
        await waiting.stop();
      }
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller register whose transaction got no answer resends the same one instead of paying twice',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount({
      network: SOLANA_NETWORKS.DEVNET,
    });
    try {
      seller.rpc.fund();
      const wires: string[] = [];
      seller.rpc.state.onSend = async (wire) => {
        wires.push(wire);
        throw new Error('The answer was lost.');
      };
      const lost = await seller.run(['seller', 'register'], YES);
      assert.equal(lost.code, 1);
      assert.match(
        lost.stderr,
        /^REGISTER_IDENTITY_UNAVAILABLE: registration is not confirmed; /m,
      );
      assert.equal(new Set(wires).size, 1);
      seller.rpc.confirms(await seller.role(), seller.home.environment);
      const land = seller.rpc.state.onSend;
      seller.rpc.state.onSend = async (wire) => {
        wires.push(wire);
        await land(wire);
      };
      const again = await seller.run(['seller', 'register'], YES);
      assert.equal(again.code, 0, again.stderr);
      assert.match(
        again.stdout,
        /^Resending the previously approved registration\.$/m,
      );
      assert.doesNotMatch(again.stdout, /yes\/no/);
      assert.match(again.stdout, /^Registered: /m);
      assert.equal(new Set(wires).size, 1);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller register names what is wrong when the chain, the index or the configuration cannot be used, and sends nothing',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      seller.rpc.fund();
      seller.rpc.state.failingMethods.add('getProgramAccounts');
      const chain = await seller.run(['seller', 'register'], YES);
      cliE2eOneLine(chain, /^REGISTER_IDENTITY_UNAVAILABLE: /);
      seller.rpc.state.failingMethods.clear();
      seller.rpc.indexState.failingMethods.add('getProgramAccounts');
      cliE2eOneLine(
        await seller.run(['seller', 'register'], YES),
        'DISCOVERY_UNAVAILABLE: the index is down or does not take registrations now; try again later or contact Gyblos',
      );
      seller.rpc.indexState.failingMethods.clear();
      await seller.writeConfig(
        seller.configText.replace(seller.index.baseUrl, seller.unreachable),
      );
      cliE2eOneLine(
        await seller.run(['seller', 'register'], YES),
        'DISCOVERY_NETWORK_FAILED: the index could not answer; try again in a few minutes',
      );
      cliE2eRefused(await seller.run(['seller', 'register', '--json']), {
        code: 'CLI_REMOTE_FAILED',
        detail: 'DISCOVERY_NETWORK_FAILED',
      });
      await seller.writeConfig('version = 1\n[node\n');
      cliE2eOneLine(
        await seller.run(['seller', 'register'], YES),
        'REGISTER_CONFIG_INVALID: configuration invalid; run `pnpm gyblos doctor`',
      );
      cliE2eRefused(await seller.run(['seller', 'register', '--json']), {
        code: 'CLI_CONFIG_INVALID',
        detail: 'REGISTER_CONFIG_INVALID',
      });
      await seller.writeConfig(
        seller.configText
          .replace('network = "mainnet"', 'network = "devnet"')
          .replace(
            seller.index.baseUrl,
            'https://discovery-mainnet.gyblos.com/v1',
          ),
      );
      cliE2eOneLine(
        await seller.run(['seller', 'register'], YES),
        /^REGISTER_NETWORK_MISMATCH: discovery\.url is the mainnet index; set it to the devnet discovery index \(https:\/\/discovery\.gyblos\.com\/v1\); nothing was sent or signed$/m,
      );
      assert.equal(seller.rpc.sent(), 0);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'a mainnet home whose configuration says devnet, and the other way round, sends nothing',
  CASE,
  async () => {
    await account(
      async (seller) => {
        seller.rpc.fund();
        await seller.writeConfig(
          seller.configText.replace(
            'network = "devnet"',
            'network = "mainnet"',
          ),
        );
        const refused = await seller.run(['seller', 'register'], YES);
        cliE2eOneLine(
          refused,
          /^REGISTER_NETWORK_MISMATCH: a mainnet seller needs its own home set up with mainnet USDC /,
        );
        assert.equal(seller.rpc.sent(), 0);
      },
      { network: SOLANA_NETWORKS.DEVNET },
    );
    await account(async (seller) => {
      seller.rpc.fund();
      await seller.writeConfig(
        seller.configText.replace('network = "mainnet"', 'network = "devnet"'),
      );
      cliE2eOneLine(
        await seller.run(['seller', 'register'], YES),
        /^REGISTER_IDENTITY_UNAVAILABLE: /,
      );
      assert.equal(seller.rpc.sent(), 0);
    });
  },
);

void test(
  'seller register tells a registered seller that publishing is off, and a removed one that it was removed',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      seller.rpc.fund();
      await seller.writeConfig(
        seller.configText.replace('publish = true', 'publish = false'),
      );
      const quiet = await seller.run(['seller', 'register'], YES);
      assert.equal(quiet.code, 0, quiet.stderr);
      assert.match(
        quiet.stdout,
        /^ {2}Publishing is off in config\.toml\. Next: set publish = true under \[discovery\] in config\.toml and restart the seller/m,
      );
      await seller.registrations.setStatus(
        (await seller.role()).nodeId,
        REGISTRATION_STATUS.REVOKED,
      );
      cliE2eOneLine(
        await seller.run(['seller', 'register'], YES),
        'DISCOVERY_NODE_REVOKED: this seller was removed from the index; contact Gyblos',
      );
      assert.equal(seller.rpc.sent(), 1);
    } finally {
      await seller.close();
    }
  },
);

void test(
  'seller register refuses extra words and unknown options without contacting anyone',
  CASE,
  async () => {
    const seller = await cliE2eSellerAccount();
    try {
      for (const extra of ['now', '--force', '--online', '--config']) {
        const refused = await seller.run(['seller', 'register', extra]);
        assert.equal(refused.code, 1);
        assert.equal(refused.stdout, '');
        assert.match(refused.stderr, /^Usage: gyblos <command> \[options\]$/m);
      }
      cliE2eRefused(await seller.run(['seller', 'register', 'now', '--json']), {
        code: 'CLI_USAGE',
      });
      assert.deepEqual(seller.index.counts(), {
        reads: 0,
        writes: 0,
        forbidden: 0,
      });
    } finally {
      await seller.close();
    }
  },
);
