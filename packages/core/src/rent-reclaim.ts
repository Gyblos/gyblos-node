export interface RentChannel {
  channelId: string;
  status: number;
  openSlot: bigint;
  rentPayer: string;
}

export interface RentReclaimRule {
  distributedStatus: number;
  rentPayer: string;
  currentSlot: bigint;
  openSlotWindow: bigint;
}

export function reclaimableChannels(
  channels: readonly RentChannel[],
  rule: RentReclaimRule,
): string[] {
  return channels
    .filter(
      (channel) =>
        channel.status === rule.distributedStatus &&
        channel.rentPayer === rule.rentPayer &&
        rule.currentSlot > channel.openSlot + rule.openSlotWindow,
    )
    .map((channel) => channel.channelId);
}

export function reclaimBatches(
  channelIds: readonly string[],
  size: number,
): string[][] {
  if (!Number.isInteger(size) || size < 1)
    throw new RangeError('reclaim batch size must be a positive integer');
  const batches: string[][] = [];
  for (let index = 0; index < channelIds.length; index += size)
    batches.push(channelIds.slice(index, index + size));
  return batches;
}
