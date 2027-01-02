import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';

import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from './components/ui/chart';
import type { Day } from './data';

const topRadius = 3;
const traffic = {
  success: { label: 'Successful', color: 'var(--primary)' },
  other: { label: 'Failed or incomplete', color: 'var(--destructive)' },
} satisfies ChartConfig;
function monthDay(day: number) {
  return new Date(day).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function UsageChart({ days }: { days: Day[] }) {
  const series = days.map((day) => ({
    date: monthDay(day.day),
    success: day.success,
    other: day.total - day.success,
  }));
  return (
    <ChartContainer config={traffic} className="h-[210px] w-full">
      <BarChart
        accessibilityLayer
        title="Daily requests by outcome in UTC"
        data={series}
        margin={{ top: 8, right: 4, left: 0, bottom: 0 }}
        barCategoryGap="24%"
      >
        <CartesianGrid vertical={false} strokeDasharray="3 4" />
        <XAxis
          dataKey="date"
          tickLine={false}
          axisLine={false}
          tickMargin={9}
          minTickGap={24}
          interval="preserveStartEnd"
        />
        <YAxis
          width="auto"
          allowDecimals={false}
          axisLine={false}
          tickLine={false}
          tickMargin={12}
          tickCount={5}
        />
        <ChartTooltip
          cursor={{ fill: 'var(--muted)' }}
          isAnimationActive={false}
          content={({ label, active }) => {
            const row = series.find((item) => item.date === label);
            return active && row ? (
              <ChartTooltipContent
                label={row.date + ' (UTC)'}
                values={{ success: row.success, other: row.other }}
              />
            ) : null;
          }}
        />
        <Bar
          dataKey="success"
          name={traffic.success.label}
          stackId="requests"
          isAnimationActive={false}
          maxBarSize={34}
          fill={traffic.success.color}
          radius={[topRadius, topRadius, 0, 0]}
        />
        <Bar
          dataKey="other"
          name={traffic.other.label}
          stackId="requests"
          isAnimationActive={false}
          maxBarSize={34}
          fill={traffic.other.color}
          radius={[topRadius, topRadius, 0, 0]}
        />
      </BarChart>
    </ChartContainer>
  );
}
