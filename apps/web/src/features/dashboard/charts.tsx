'use client';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { MetricsSample } from '@/lib/types';
import { formatBytes, formatTime } from '@/lib/utils';

const axis = { stroke: 'var(--muted-foreground)', fontSize: 11, tickLine: false, axisLine: false } as const;

function ChartTooltip({
  active,
  payload,
  label,
  format,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?: number;
  format: (v: number) => string;
}) {
  if (!active || !payload?.length || label === undefined) return null;
  return (
    <div className="rounded-md border bg-surface px-3 py-2 text-xs shadow-md">
      <div className="mb-1 text-muted-foreground tabular">{formatTime(label)}</div>
      {payload.map((p) => (
        <div key={p.name} className="flex items-center gap-2">
          <span className="size-2 rounded-full" style={{ background: p.color }} />
          <span className="text-muted-foreground">{p.name}</span>
          <span className="ml-auto pl-4 font-mono tabular">{format(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function Legend({ items }: { items: Array<{ label: string; color: string; value: string }> }) {
  return (
    <div className="flex flex-wrap items-center gap-4 text-xs">
      {items.map((i) => (
        <div key={i.label} className="flex items-center gap-1.5">
          <span className="h-0.5 w-3 rounded-full" style={{ background: i.color }} />
          <span className="text-muted-foreground">{i.label}</span>
          <span className="font-mono tabular">{i.value}</span>
        </div>
      ))}
    </div>
  );
}

export function UsageChart({ samples }: { samples: MetricsSample[] }) {
  const data = samples.map((s) => ({ ts: s.ts, cpu: s.cpuPercent, mem: s.memPercent }));
  const last = samples[samples.length - 1];
  return (
    <div className="space-y-3">
      <Legend
        items={[
          { label: 'CPU', color: 'var(--chart-1)', value: last ? `%${last.cpuPercent.toFixed(1)}` : '—' },
          { label: 'RAM', color: 'var(--chart-2)', value: last ? `%${last.memPercent.toFixed(1)}` : '—' },
        ]}
      />
      <div className="h-56">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: -18 }}>
            <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
            <XAxis dataKey="ts" type="number" domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => formatTime(v).slice(0, 5)} minTickGap={48} {...axis} />
            <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} {...axis} />
            <Tooltip content={<ChartTooltip format={(v) => `%${v.toFixed(1)}`} />} cursor={{ stroke: 'var(--border-strong)' }} />
            <Area name="CPU" dataKey="cpu" type="monotone" stroke="var(--chart-1)" strokeWidth={1.5} fill="var(--chart-1)" fillOpacity={0.08} isAnimationActive={false} />
            <Area name="RAM" dataKey="mem" type="monotone" stroke="var(--chart-2)" strokeWidth={1.5} fill="var(--chart-2)" fillOpacity={0.06} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export function NetworkChart({ samples }: { samples: MetricsSample[] }) {
  const data = samples.map((s) => ({ ts: s.ts, rx: s.netRxBytesPerSec, tx: s.netTxBytesPerSec }));
  const last = samples[samples.length - 1];
  return (
    <div className="space-y-3">
      <Legend
        items={[
          { label: 'İndirme', color: 'var(--chart-1)', value: last ? `${formatBytes(last.netRxBytesPerSec)}/s` : '—' },
          { label: 'Yükleme', color: 'var(--chart-3)', value: last ? `${formatBytes(last.netTxBytesPerSec)}/s` : '—' },
        ]}
      />
      <div className="h-56">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 6 }}>
            <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
            <XAxis dataKey="ts" type="number" domain={['dataMin', 'dataMax']} tickFormatter={(v: number) => formatTime(v).slice(0, 5)} minTickGap={48} {...axis} />
            <YAxis tickFormatter={(v: number) => formatBytes(v, 0)} width={56} {...axis} />
            <Tooltip content={<ChartTooltip format={(v) => `${formatBytes(v)}/s`} />} cursor={{ stroke: 'var(--border-strong)' }} />
            <Area name="İndirme" dataKey="rx" type="monotone" stroke="var(--chart-1)" strokeWidth={1.5} fill="var(--chart-1)" fillOpacity={0.08} isAnimationActive={false} />
            <Area name="Yükleme" dataKey="tx" type="monotone" stroke="var(--chart-3)" strokeWidth={1.5} fill="var(--chart-3)" fillOpacity={0.06} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
