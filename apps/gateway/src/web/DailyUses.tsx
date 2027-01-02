import { amount } from './common';
import { Progress } from './components/ui/progress';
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
  return (
    <>
      <DailyUse
        label={account.creditsEnabled ? 'Free and external models' : undefined}
        used={today - account.paid}
        limit={account.limit}
      />
      {account.creditsEnabled && (
        <DailyUse
          label="Paid models"
          used={account.paid}
          limit={account.limit}
        />
      )}
    </>
  );
}
