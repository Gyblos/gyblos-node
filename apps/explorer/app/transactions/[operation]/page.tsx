import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { DepositSplit } from '../../../components/deposit-split';
import { DetailFrame } from '../../../components/page-frame';
import { SolanaLink } from '../../../components/solana-link';
import {
  KindTile,
  txContext,
  TxSeller,
} from '../../../components/transactions';
import {
  FactList,
  LongCode,
  NONE,
  Unavailable,
  type Fact,
} from '../../../components/ui';
import { getChainTxs } from '../../../lib/chain-txs';
import {
  CHAIN_TX_LABELS,
  depositSplit,
  operationBefore,
  operationId,
  txRow,
  txTitle,
  type ChainTx,
} from '../../../lib/chain-txs-shape';
import { addressHref, explorerTxUrl } from '../../../lib/config';
import { CHAIN_TXS, PAGES } from '../../../lib/constants';
import { getDiscovery } from '../../../lib/discovery-render';
import { count, short } from '../../../lib/format';
import { publishedPath } from '../../../lib/network';
import { pageMetadata } from '../../../lib/page-meta';
import { requestNetwork } from '../../../lib/request-network';
import { requestTimeZone } from '../../../lib/request-time-zone';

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

const recipientFacts = ({ recipients }: ChainTx, treasury: string): Fact[] =>
  [
    {
      label: 'Paid to address',
      addresses: recipients.filter((address) => address !== treasury),
    },
    {
      label: 'Gyblos fee address',
      addresses: recipients.filter((address) => address === treasury),
    },
  ].flatMap(({ label, addresses }) =>
    addresses.length
      ? [
          {
            label,
            value: addresses.map((address) => (
              <div key={address}>
                <LongCode
                  value={address}
                  label="address"
                  href={addressHref(address)}
                />
              </div>
            )),
          },
        ]
      : [],
  );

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
  if (page.error)
    return (
      <DetailFrame mark={null} up={LIST} title="Transaction">
        <Unavailable />
      </DetailFrame>
    );
  const tx = page.transactions.find((item) => operationId(item) === id);
  if (!tx) notFound();
  const context = txContext(snapshot, page.treasury, format);
  const row = txRow(tx, context.owners, context.treasury);
  const split = depositSplit(tx);
  return (
    <DetailFrame
      mark={<KindTile kind={tx.kind} size="lg" />}
      up={LIST}
      kind={CHAIN_TX_LABELS[tx.kind]}
      title={txTitle(row)}
      actions={<SolanaLink href={explorerTxUrl(tx.signature, network)} />}
    >
      <div className="grid gap-3 lg:gap-4">
        {split ? <DepositSplit split={split} /> : null}
        <FactList
          rows={[
            {
              label: 'Seller',
              value: <TxSeller row={row} context={context} />,
            },
            {
              label: 'Channel',
              value: (
                <LongCode
                  value={tx.channel}
                  label="channel address"
                  href={addressHref(tx.channel)}
                />
              ),
            },
            { label: 'Time', value: row.at ? format.zoned(row.at) : NONE },
            {
              label: 'Signature',
              value: <LongCode value={tx.signature} label="signature" />,
            },
            ...recipientFacts(tx, page.treasury),
            { label: 'Slot', value: count(tx.slot) },
            {
              label: 'Payments program',
              value: (
                <LongCode
                  value={page.programId}
                  label="program address"
                  href={addressHref(page.programId)}
                />
              ),
            },
            ...(row.detail.length
              ? [{ label: 'Note', value: row.detail.join(', ') }]
              : []),
          ]}
        />
      </div>
    </DetailFrame>
  );
}
