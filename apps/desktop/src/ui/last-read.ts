import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import type { DesktopChannel, DesktopChannelList } from '../channels-model';
import { asLanded, asReturned } from '../channels/as-read';
import { CHANNEL_ROWS, openingChannelsAtomic } from './channel-rows';

export function payable(rows: readonly DesktopChannel[], balance: string) {
  let free = BigInt(balance);
  return rows.map((row) => {
    if (!openingChannelsAtomic([row])) return row;
    const deposit = BigInt(row.depositAtomic);
    if (deposit > free) return { ...row, refundSettled: true };
    free -= deposit;
    return row;
  });
}

type LastRead = Pick<DesktopChannelList, 'channels' | 'elsewhere' | 'wallet'>;
type Move = { atomic: bigint; confirmed: boolean };
type Moved = {
  row: DesktopChannel;
  read: string | null;
  paid?: Move;
  refund?: Move;
};
type Story = ReadonlySet<Move>;

const isClosed = (row: DesktopChannel) =>
  row.state === BUYER_CHANNEL_STATES.CLOSED;
const isOver = (row: DesktopChannel) =>
  isClosed(row) || (row.refundSettled && !row.depositPending);
const isEnding = (row: DesktopChannel) =>
  isClosed(row) ||
  row.refundSettled ||
  row.state === BUYER_CHANNEL_STATES.RETURNING;

function movesOf(
  row: DesktopChannel,
  last: DesktopChannel | undefined,
  elsewhere: boolean,
): Moved | null {
  const over = !!last && isOver(last) && !elsewhere;
  if (over) return { row: isClosed(row) ? row : asReturned(row), read: null };
  const held = !!last && (elsewhere || !last.depositPending);
  if (!held && row.depositPending && isEnding(row)) return { row, read: null };
  if (elsewhere && !last) return null;
  const read = held ? last.depositAtomic : '0';
  const more = BigInt(row.depositAtomic) - BigInt(read);
  const deposit = more > 0n ? row.depositAtomic : read;
  const moved: Moved = {
    row: { ...row, depositAtomic: deposit },
    read: held ? read : null,
    ...(more > 0n && {
      paid: { atomic: -more, confirmed: !row.depositPending },
    }),
  };
  if (!isEnding(row)) return moved;
  if (row.returnsAtomic === null || row.refundLost)
    return elsewhere ? moved : null;
  const returns = BigInt(row.returnsAtomic) + (more < 0n ? -more : 0n);
  const confirmed = isClosed(row) || row.refundSettled;
  return { ...moved, refund: { atomic: returns, confirmed } };
}

const inWallet = ({ read, paid }: Moved, story: Story) =>
  read === null && !!paid?.confirmed && !story.has(paid) ? -paid.atomic : 0n;

function stories(moves: readonly Move[]) {
  let found: Story[] = [new Set()];
  for (const move of moves)
    found = found.flatMap((story) => [story, new Set([...story, move])]);
  return found;
}

const movesIn = (story: Story, confirmed: boolean) =>
  [...story].filter((move) => move.confirmed === confirmed).length;

function explain(rows: readonly Moved[], balance: string, shown: string) {
  const moves = rows.flatMap(({ paid, refund }) => [
    ...(paid ? [paid] : []),
    ...(refund ? [refund] : []),
  ]);
  if (moves.length > CHANNEL_ROWS.openingStories) return null;
  const change = BigInt(shown) - BigInt(balance);
  const told = stories(moves)
    .map((story) => ({
      story,
      free: rows.reduce(
        (sum, row) => sum - inWallet(row, story),
        BigInt(shown),
      ),
    }))
    .filter(
      ({ story, free }) =>
        free >= 0n &&
        [...story].reduce((sum, { atomic }) => sum + atomic, 0n) === change &&
        rows.every(
          ({ paid, refund }) =>
            !paid || !refund || !story.has(refund) || story.has(paid),
        ),
    )
    .sort(
      (first, second) =>
        movesIn(second.story, true) - movesIn(first.story, true) ||
        movesIn(first.story, false) - movesIn(second.story, false),
    );
  return told[0] ?? null;
}

function rowIn({ row, read, paid, refund }: Moved, story: Story) {
  if (refund && (story.has(refund) || isClosed(row)))
    return isClosed(row) ? row : asReturned(row);
  if (refund) {
    const unpaid = paid && read !== null && !story.has(paid) ? paid.atomic : 0n;
    const deposit = BigInt(row.usedAtomic) + refund.atomic + unpaid;
    return asLanded({ ...row, depositAtomic: String(deposit) });
  }
  if (read === null) return row;
  return asLanded(
    paid && !story.has(paid) ? { ...row, depositAtomic: read } : row,
  );
}

const overspent = (row: DesktopChannel) =>
  !isEnding(row) &&
  BigInt(row.usedAtomic) >
    (row.depositPending ? 0n : BigInt(row.depositAtomic));

export function channelsSince(
  rows: readonly DesktopChannel[],
  { channels: before, elsewhere = [], wallet }: LastRead,
  shown: string,
) {
  if (!wallet) return null;
  const last = new Map(before.map((row) => [row.channelId, row]));
  const others = new Set(elsewhere.map((row) => row.channelId));
  const named = new Set(rows.map((row) => row.channelId));
  const moved = rows.flatMap(
    (row) =>
      movesOf(row, last.get(row.channelId), others.has(row.channelId)) ?? [],
  );
  const vanished = before.some(
    (row) =>
      row.channelId !== '' &&
      !named.has(row.channelId) &&
      !isClosed(row) &&
      !row.refundSettled,
  );
  if (vanished || moved.length < rows.length) return null;
  const told = explain(moved, wallet.balanceAtomic, shown);
  if (!told) return null;
  const { story, free } = told;
  const listed = moved.map((item) => rowIn(item, story));
  if (listed.some(overspent)) return null;
  const left = moved.map(({ paid }) => !!paid && story.has(paid));
  const checked = payable(
    listed.map((row, index) => (left[index] ? asLanded(row) : row)),
    String(free),
  );
  const ending = moved.filter(({ refund }) => refund);
  return {
    channels: listed.map((row, index) => (left[index] ? row : checked[index]!)),
    counted: checked.map((row, index) =>
      inWallet(moved[index]!, story) > 0n
        ? {
            ...moved[index]!.row,
            state: BUYER_CHANNEL_STATES.OPENING,
            depositPending: true,
            refundSettled: false,
          }
        : row,
    ),
    elsewhere: elsewhere
      .filter((item) =>
        ending.every(({ row }) => row.channelId !== item.channelId),
      )
      .concat(
        ending.flatMap(({ row, refund }) =>
          refund && !story.has(refund) && isClosed(row)
            ? [
                {
                  channelId: row.channelId,
                  heldAtomic: String(refund.atomic),
                },
              ]
            : [],
        ),
      ),
  };
}
