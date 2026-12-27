import { testRenewal } from '../support/cli-e2e-renewal';
import { CLI_E2E_SLOW } from '../support/cli-e2e-slow';

testRenewal({
  title:
    'a question that needs a new channel because the deposit is spent is answered once on that channel',
  closeFinalMs: CLI_E2E_SLOW.finalMs,
});
