import type { DesktopChannel } from '../channels-model';
import { usdcDigits } from '../funding/model';
import { DESKTOP_LINK } from '../links/model';
import { solAmount } from '../recovery-model';
import { CHANNEL_COPY } from './channel-copy';
import { CHANNEL_ROWS, channelReturnsAtomic } from './channel-rows';
import { BUTTON_VARIANT } from './constants';
import { DesktopLinkAnchor } from './DesktopLink';
import { FormActions } from './Form';
import { shortReference } from './history-presentation';
import { Facts, Pair } from './Management';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { TONE } from './status-tone';
import { Button } from './UI';

const usdc = (atomic: string) => usdcDigits(atomic) + ' USDC';

export function CloseChannelDialog({
  channel,
  close,
  confirm,
}: {
  channel: DesktopChannel;
  close(): void;
  confirm(): void;
}) {
  const minutes = Math.ceil(
    (channel.withdrawDelaySeconds * CHANNEL_ROWS.secondMs) /
      CHANNEL_ROWS.minuteMs,
  );
  return (
    <Modal title={CHANNEL_COPY.closeTitle} close={close}>
      <Facts compact>
        <Pair
          label="Seller"
          value={<code>{shortReference(channel.sellerNodeId)}</code>}
        />
        <Pair label="Spent so far" value={usdc(channel.usedAtomic)} />
        <Pair
          label="Comes back to your wallet"
          value={usdc(channelReturnsAtomic(channel))}
        />
      </Facts>
      <p className="ui-help-text">
        {CHANNEL_COPY.closeExplain(minutes)}{' '}
        <DesktopLinkAnchor kind={DESKTOP_LINK.CLOSE_DOCS}>
          {CHANNEL_COPY.learnMore}
        </DesktopLinkAnchor>
      </p>
      <FormActions>
        <Button onClick={close}>Cancel</Button>
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          onClick={() => {
            close();
            confirm();
          }}
        >
          Close channel
        </Button>
      </FormActions>
    </Modal>
  );
}

export function RecoverChannelDialog({
  channel,
  solLamports,
  close,
  addSol,
  retry,
}: {
  channel: DesktopChannel;
  solLamports: string | null;
  close(): void;
  addSol(): void;
  retry(): void;
}) {
  const returns = usdc(channelReturnsAtomic(channel));
  const fee = solAmount(String(CHANNEL_ROWS.feeLamports));
  return (
    <Modal title={'Return ' + returns} close={close}>
      <p className="ui-help-text">{CHANNEL_COPY.recoverExplain}</p>
      <Facts compact>
        <Pair
          label="Seller"
          value={<code>{shortReference(channel.sellerNodeId)}</code>}
        />
        <Pair label="Returns to your wallet" value={returns} />
        <Pair label="Network fee" value={fee} />
        <Pair
          label="SOL in your wallet"
          value={solLamports === null ? '—' : solAmount(solLamports)}
        />
      </Facts>
      <Notice tone={TONE.WARNING}>{CHANNEL_COPY.recoverAddSol(fee)}</Notice>
      <FormActions>
        <Button onClick={close}>Cancel</Button>
        <Button
          onClick={() => {
            close();
            addSol();
          }}
        >
          Add SOL
        </Button>
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          onClick={() => {
            close();
            retry();
          }}
        >
          Try again
        </Button>
      </FormActions>
    </Modal>
  );
}
