import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { cx } from '../../../components/board/cx';
import { SURFACE } from '../../../components/board/styles';
import { OperationChip } from '../../../components/channel-txs';
import { PageFrame } from '../../../components/page-frame';
import { SellerCell } from '../../../components/seller-cell';
import { Addr, Unavailable } from '../../../components/ui';
import { getChainTxs } from '../../../lib/chain-txs';
import {
  operationBefore,
  operationId,
  sellerOwners,
  txRow,
  type ChainTx,
} from '../../../lib/chain-txs-shape';
import { explorerTxUrl } from '../../../lib/config';
import { CHAIN_TXS, DISPLAY, PAGES } from '../../../lib/constants';
import { getDiscovery } from '../../../lib/discovery-render';
import { count, short, type ZoneFormat } from '../../../lib/format';
import { publishedPath } from '../../../lib/network';
import { pageMetadata } from '../../../lib/page-meta';
import { requestNetwork } from '../../../lib/request-network';
import { requestTimeZone } from '../../../lib/request-time-zone';
import {
  githubByNode,
  namesByNode,
  sellerHref,
} from '../../../lib/seller-identity';

export const dynamic = 'force-dynamic';

const LIST = { label: 'Transactions', href: PAGES.transactions };

export async function generateMetadata({
  params,
}: {
  params: Promise<{ operation: string }>;
}): Promise<Metadata> {
  const id = (await params).operation;
  const [, signature] = id.split('-');
  if (!operationBefore(id) || !signature) return {};
  const { network } = await requestNetwork();
  return {
    ...pageMetadata(
      `Transaction ${short(signature)}`,
      publishedPath(`${PAGES.transactions}/${id}`, network),
      `Amount, fees, channel and recipients of the Gyblos payment transaction ${signature} on Solana.`,
    ),
    robots: { index: false, follow: true },
  };
}

function OperationFields({
  tx,
  row,
  format,
}: {
  tx: ChainTx;
  row: ReturnType<typeof txRow>;
  format: ZoneFormat;
}) {
  const fields = [
    ['Time', format.zoned(row.at)],
    ['Slot', count(tx.slot)],
    ['Instruction', count(tx.instructionIndex)],
    ['Amount', row.amount],
    ['Gyblos fee', row.parts.gyblosFees],
    ['Program fee', row.parts.programTreasury],
    ['Back to buyer', row.parts.refunded],
  ];
  return (
    <>
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt className="text-sm text-muted">{label}</dt>
          <dd className="font-mono">{value ?? '—'}</dd>
        </div>
      ))}
    </>
  );
}

function Recipients({ addresses }: { addresses: string[] }) {
  if (!addresses.length) return null;
  return (
    <div>
      <dt className="text-sm text-muted">Recipients</dt>
      <dd className="flex flex-col items-start font-mono">
        {addresses.map((address) => (
          <Addr key={address} value={address} />
        ))}
      </dd>
    </div>
  );
}

function SolanaLink({ href }: { href: string }) {
  return (
    <a
      className="text-sm underline decoration-line underline-offset-2"
      href={href}
    >
      View transaction on Solana Explorer ↗
    </a>
  );
}

export default async function OperationPage({
  params,
}: {
  params: Promise<{ operation: string }>;
}) {
  const id = (await params).operation;
  const before = operationBefore(id);
  if (!before) notFound();
  const { network } = await requestNetwork();
  const [page, snapshot, { format }] = await Promise.all([
    getChainTxs(before, null, CHAIN_TXS.pageRows, network),
    getDiscovery(),
    requestTimeZone(),
  ]);
  const title = short(
    id.split('-')[1] ?? null,
    DISPLAY.signatureEdge,
    DISPLAY.signatureEdge,
  );
  if (page.error)
    return (
      <PageFrame title={title} list={LIST}>
        <Unavailable title="Transaction" />
      </PageFrame>
    );
  const tx = page.transactions.find((item) => operationId(item) === id);
  if (!tx) notFound();
  const row = txRow(tx, sellerOwners(snapshot.sellers), page.treasury);
  const seller = row.seller;
  return (
    <PageFrame title={title} list={LIST}>
      <section
        aria-label="Transaction summary"
        className={cx('mt-4 space-y-5 p-5', SURFACE.panel)}
      >
        <OperationChip kind={row.kind} />
        <p className="break-all font-mono text-sm">{tx.signature}</p>
        <dl className="grid grid-cols-2 gap-5 md:grid-cols-4">
          <OperationFields tx={tx} row={row} format={format} />
          <div>
            <dt className="text-sm text-muted">Channel</dt>
            <dd className="font-mono">
              <Addr value={tx.channel} />
            </dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Payments program</dt>
            <dd className="font-mono">
              <Addr value={page.programId} />
            </dd>
          </div>
          <Recipients addresses={tx.recipients} />
          {seller && (
            <div>
              <dt className="text-sm text-muted">Seller</dt>
              <dd>
                <SellerCell
                  nodeId={seller.nodeId}
                  name={namesByNode(snapshot.network).get(seller.nodeId)}
                  github={
                    githubByNode(snapshot.network).get(seller.nodeId) ?? null
                  }
                  href={sellerHref(seller.nodeId)}
                />
              </dd>
            </div>
          )}
        </dl>
        {row.detail.map((note) => (
          <p className="text-sm text-muted" key={note}>
            {note}
          </p>
        ))}
        <SolanaLink href={explorerTxUrl(tx.signature, network)} />
      </section>
    </PageFrame>
  );
}
