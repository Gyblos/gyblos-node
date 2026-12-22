// Owns the reads of Gyblos channels after their open: (4) each followed channel's own signature list,
// its later successful transactions read in full, oldest first, at most CHAIN_INDEX.maxReadsPerChannelPoll
// per poll; and (5) channel accounts. Half of each run's polls go to channels never polled, half to the
// least recently polled, each at most every CHAIN_INDEX.followIntervalMs, so new opens (anyone can open
// one with a Gyblos memo) never starve known channels. A list that fills a whole page in one poll is a
// flood (only an attack produces it): the channel is no longer listed, but its account state is still
// read with the other Gyblos channels'.
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
} from 'drizzle-orm';

import {
  CHAIN_CHANNEL_CLOSED,
  CHAIN_INDEX,
  CHAIN_INSTRUCTIONS,
} from '../constants';
import { chainChannels, chainInstructions } from '../schema';
import { channelState } from './channel-account';
import type { ChainTransaction } from './decode';
import { ownedBatch } from './owned';
import { readTransaction, type ChainRun } from './run';
import { channelStateUpserts, followUpdate, transactionWrites } from './writes';

const followed = {
  channel: chainChannels.channel,
  until: chainChannels.followUntil,
  status: chainChannels.status,
  accountReadAt: chainChannels.accountReadAt,
  deallocSlot: chainChannels.deallocSlot,
};

async function dueChannels(run: ChainRun) {
  const half = Math.ceil(CHAIN_INDEX.maxFollowedPerRun / 2);
  const due = lte(
    chainChannels.followedAt,
    run.now - CHAIN_INDEX.followIntervalMs,
  );
  const [fresh, known] = await run.orm.batch([
    run.orm
      .select(followed)
      .from(chainChannels)
      .where(
        and(eq(chainChannels.following, 1), isNull(chainChannels.followedAt)),
      )
      .limit(half),
    run.orm
      .select(followed)
      .from(chainChannels)
      .where(
        and(
          eq(chainChannels.following, 1),
          isNotNull(chainChannels.followedAt),
          due,
        ),
      )
      .orderBy(asc(chainChannels.followedAt))
      .limit(half),
  ]);
  // Known channels first: they never wait behind a burst of new opens.
  return [...known, ...fresh];
}

export async function followChannels(run: ChainRun) {
  for (const channel of await dueChannels(run)) {
    if (run.rpc.remaining() <= 0 || run.leaseLost) break;
    await followChannel(run, channel);
  }
  return run.followed;
}

interface FollowedChannel {
  channel: string;
  until: string | null;
  status: string | null;
  accountReadAt: number | null;
  deallocSlot: number | null;
}

function tailDrained(
  followed: FollowedChannel,
  page: unknown[],
  now: number,
): boolean {
  return (
    page.length === 0 &&
    followed.status === CHAIN_CHANNEL_CLOSED &&
    followed.accountReadAt !== null &&
    followed.accountReadAt <= now - CHAIN_INDEX.followIntervalMs
  );
}

async function terminalIndexed(
  run: ChainRun,
  channel: string,
): Promise<boolean> {
  const rows = await run.orm
    .select({ kind: chainInstructions.kind })
    .from(chainInstructions)
    .where(
      and(
        eq(chainInstructions.channel, channel),
        inArray(chainInstructions.kind, [
          CHAIN_INSTRUCTIONS.RECLAIM,
          CHAIN_INSTRUCTIONS.DISTRIBUTE,
        ]),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function followChannel(run: ChainRun, followed: FollowedChannel) {
  const { channel, until } = followed;
  const page = await run.rpc.signatures(channel, until ? { until } : {});
  run.followed += 1;
  if (page.length >= CHAIN_INDEX.signaturesPerPage) {
    const owned = await ownedBatch(
      run.orm,
      [
        followUpdate(
          run.orm,
          channel,
          { until, following: false },
          run.now,
          run.lease,
        ),
      ],
      run.lease,
    );
    if (!owned) {
      run.leaseLost = true;
      return;
    }
    run.flooded += 1;
    return;
  }
  if (
    tailDrained(followed, page, run.now) &&
    (await terminalIndexed(run, channel))
  ) {
    const owned = await ownedBatch(
      run.orm,
      [
        followUpdate(
          run.orm,
          channel,
          { until, following: false },
          run.now,
          run.lease,
        ),
      ],
      run.lease,
    );
    if (!owned) run.leaseLost = true;
    return;
  }
  const read: ChainTransaction[] = [];
  let newest = until;
  let failure: unknown;
  let deallocSlot = followed.deallocSlot;
  let deallocSlotDone = false;
  let interrupted = false;
  try {
    for (const entry of [...page].reverse()) {
      if (deallocSlot !== null && entry.slot > deallocSlot) {
        deallocSlotDone = true;
        break;
      }
      if (!entry.failed) {
        if (
          read.length >= CHAIN_INDEX.maxReadsPerChannelPoll ||
          run.rpc.remaining() <= 0
        ) {
          interrupted = true;
          break;
        }
        const tx = await readTransaction(run, entry.signature);
        read.push(tx);
        if (deallocSlot === null && tx.zeroedAccounts.includes(channel))
          deallocSlot = entry.slot;
      }
      newest = entry.signature;
    }
    if (deallocSlot !== null && !interrupted) deallocSlotDone = true;
  } catch (error) {
    failure = error;
  }
  const deallocated = deallocSlotDone && !failure;
  if (!run.leaseLost) {
    const owned = await ownedBatch(
      run.orm,
      [
        followUpdate(
          run.orm,
          channel,
          {
            until: newest,
            following: !deallocated,
            deallocSlot,
            ...(interrupted || failure ? {} : { readTo: run.now }),
          },
          run.now,
          run.lease,
        ),
        ...transactionWrites(
          run.orm,
          read,
          run.now,
          run.lease,
          run.feeTreasury,
        ),
      ],
      run.lease,
    );
    if (!owned) run.leaseLost = true;
  }
  if (failure) throw failure;
}

// (5) Accounts of the channels this run touched, of channels never read, and of every Gyblos channel
// not closed whose state is older than the follow interval (one call per hundred).
export async function refreshChannels(run: ChainRun) {
  const stale = await run.orm
    .select({ channel: chainChannels.channel })
    .from(chainChannels)
    .where(
      or(
        isNull(chainChannels.accountReadAt),
        and(
          eq(chainChannels.gyblos, 1),
          or(
            isNull(chainChannels.status),
            ne(chainChannels.status, CHAIN_CHANNEL_CLOSED),
          ),
          lte(
            chainChannels.accountReadAt,
            run.now - CHAIN_INDEX.followIntervalMs,
          ),
        ),
      ),
    )
    .orderBy(asc(chainChannels.accountReadAt))
    .limit(CHAIN_INDEX.accountsPerRequest);
  for (const { channel } of stale) run.touched.add(channel);
  const channels = [...run.touched];
  let read = 0;
  for (
    let start = 0;
    start < channels.length && run.rpc.remaining() > 0 && !run.leaseLost;
    start += CHAIN_INDEX.accountsPerRequest
  ) {
    const batch = channels.slice(start, start + CHAIN_INDEX.accountsPerRequest);
    const accounts = await run.rpc.accounts(batch);
    const [first, ...rest] = channelStateUpserts(
      run.orm,
      batch.map((channel, index) => ({
        channel,
        state: channelState(accounts[index] ?? null, run.channelProgram),
      })),
      run.now,
      run.lease,
    );
    if (first && !run.leaseLost) {
      const owned = await ownedBatch(run.orm, [first, ...rest], run.lease);
      if (!owned) run.leaseLost = true;
    }
    read += batch.length;
  }
  return read;
}
