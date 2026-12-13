// One recipient of each charge, in basis points; the first is always payTo.
export interface UptoSplit {
  recipient: string;
  bps: number;
}
