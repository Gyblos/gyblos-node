import { cn } from 'cn';
import * as React from 'react';
import { ResponsiveContainer, Tooltip } from 'recharts';

export type ChartConfig = Record<string, { label: string; color: string }>;
const ChartContext = React.createContext<ChartConfig>({});

export function ChartContainer({
  className,
  children,
  config,
  ...props
}: React.ComponentProps<'div'> & {
  config: ChartConfig;
  children: React.ComponentProps<typeof ResponsiveContainer>['children'];
}) {
  return (
    <ChartContext.Provider value={config}>
      <div
        data-slot="chart"
        className={cn(
          'flex min-w-0 justify-center text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line]:stroke-border [&_.recharts-tooltip-cursor]:stroke-muted-foreground [&_.recharts-surface:focus-visible]:outline-ring',
          className,
        )}
        {...props}
      >
        <ResponsiveContainer initialDimension={{ width: 320, height: 200 }}>
          {children}
        </ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
}
export const ChartTooltip = Tooltip;
export function ChartTooltipContent({
  label,
  values,
}: {
  label: string;
  values: Record<string, number>;
}) {
  const config = React.useContext(ChartContext);
  return (
    <div
      data-slot="chart-tooltip"
      className="grid min-w-40 gap-2 rounded-lg border bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-md"
    >
      <strong className="font-semibold">{label}</strong>
      {Object.entries(config).map(([key, item]) => (
        <div key={key} className="flex items-center gap-2">
          <span
            className="size-2 rounded-xs"
            style={{ backgroundColor: item.color }}
          />
          <span className="text-muted-foreground">{item.label}</span>
          <span className="ml-auto pl-4 font-medium tabular-nums">
            {values[key]?.toLocaleString('en-US')}
          </span>
        </div>
      ))}
    </div>
  );
}
