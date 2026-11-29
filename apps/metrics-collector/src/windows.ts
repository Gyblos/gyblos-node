export interface Bucket {
  start: number;
  end: number;
}
export interface StatsWindow extends Bucket {
  cuts: readonly number[];
  all: boolean;
}
