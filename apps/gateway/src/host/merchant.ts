import { DIAGNOSTICS as DIAG } from '../constants';
import { fault } from '../native-log';
import { runMerchantHost } from './merchant-host';

async function main() {
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await runMerchantHost(process.env, process.argv.slice(2), abort.signal);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

if (import.meta.main)
  void main().catch(() => {
    fault(DIAG.phase.STARTUP);
    process.exitCode = 1;
  });
