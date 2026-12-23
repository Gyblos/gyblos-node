import { gistUrl } from '../lib/config';
import { SELLER_NAME } from '../lib/constants';
import { short } from '../lib/format';
import type { GithubAccount } from '../lib/network-status';
import { sellerHref, sellerNameHint } from '../lib/seller-identity';
import { cx } from './board/cx';
import { Icon } from './board/icon';
import { StatusDot } from './board/status-dot';
import { TextLink } from './board/text-link';
import { VerifiedIcon } from './icons';
import { Robot } from './robot';
import { CODE } from './ui';

export const sellerLabel = (nodeId: string, github: GithubAccount | null) =>
  github ? `@${github.account}` : short(nodeId);

export function VerifiedMark({ github }: { github: GithubAccount | null }) {
  if (!github) return null;
  return (
    <a
      className="inline-flex shrink-0"
      href={gistUrl(github)}
      title="GitHub account verified by the discovery index: open the proof gist"
    >
      <Icon
        icon={VerifiedIcon}
        label="Verified GitHub account: open the proof gist"
        className="size-3.5 text-signal-ink"
      />
    </a>
  );
}

export function SellerName({ name }: { name: string | null }) {
  if (!name) return null;
  return (
    <span
      className="max-w-40 truncate text-xs text-dim"
      title={sellerNameHint(name)}
    >
      <bdi>{name}</bdi>
      <span className="sr-only">, {SELLER_NAME.hint}</span>
    </span>
  );
}

export function SellerCell({
  nodeId,
  github,
  name = null,
  online = false,
  href = sellerHref(nodeId),
}: {
  nodeId: string;
  github: GithubAccount | null;
  name?: string | null;
  online?: boolean;
  href?: string;
}) {
  return (
    <span className="inline-flex items-center gap-[9px] align-top">
      <Robot nodeId={nodeId} />
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <TextLink href={href} title={nodeId} className={cx(CODE)}>
          {sellerLabel(nodeId, github)}
        </TextLink>
        <VerifiedMark github={github} />
        {online ? <StatusDot label="Online" /> : null}
        <SellerName name={name} />
      </span>
    </span>
  );
}
