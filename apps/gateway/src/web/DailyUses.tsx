import { amount } from './common';
import { Progress } from './components/ui/progress';
import { dailyUses } from './view';
import type { Props } from './Workspace';

function DailyUse({
  label,
  used,
  limit,
}: {
  label?: string;
  used: number;
  limit: number;
}) {
  return (
    <>
      <span className="text-sm tabular-nums text-muted-foreground">
        {label && <span className="block">{label}</span>}
        <strong className="text-2xl text-foreground">
          {amount(used)}
        </strong> / {amount(limit)} requests
      </span>
      <Progress
        max={limit}
        value={used}
        aria-label={label ? label + ' used today' : 'Daily requests used'}
      />
    </>
  );
}

export function DailyUses({
  today,
  account,
}: Pick<Props, 'account'> & { today: number }) {
  return dailyUses(account, today).map(({ label, used }) => (
    <DailyUse
      key={label ?? 'all'}
      label={label}
      used={used}
      limit={account.limit}
    />
  ));
}
