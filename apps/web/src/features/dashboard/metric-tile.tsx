import { Area, AreaChart, ResponsiveContainer, YAxis } from 'recharts';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

function toneFor(percent: number | undefined) {
  if (percent === undefined) return 'bg-muted-foreground/40';
  if (percent >= 90) return 'bg-danger';
  if (percent >= 75) return 'bg-warning';
  return 'bg-foreground/70';
}

/** Tek bir kaynak göstergesi: büyük değer, alt satır, doluluk çubuğu ve mini grafik. */
export function MetricTile({
  label,
  value,
  sub,
  percent,
  series,
  color = 'var(--chart-1)',
  loading,
}: {
  label: string;
  value: string;
  sub: string;
  percent?: number;
  series?: number[];
  color?: string;
  loading?: boolean;
}) {
  const data = (series ?? []).map((v, i) => ({ i, v }));
  return (
    <div className="relative overflow-hidden rounded-lg border bg-surface p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      {loading ? (
        <>
          <Skeleton className="mt-2 h-7 w-24" />
          <Skeleton className="mt-2 h-3 w-32" />
        </>
      ) : (
        <>
          <div className="mt-1.5 font-mono text-2xl font-medium tracking-tight tabular">{value}</div>
          <div className="mt-0.5 text-xs text-muted-foreground tabular">{sub}</div>
        </>
      )}
      {percent !== undefined && (
        <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-muted">
          <div className={cn('h-full rounded-full transition-[width] duration-500', toneFor(percent))} style={{ width: `${Math.min(100, percent)}%` }} />
        </div>
      )}
      {data.length > 1 && (
        <div className="pointer-events-none absolute right-3 top-3 h-10 w-24 opacity-80">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
              <YAxis hide domain={[0, 'dataMax']} />
              <Area dataKey="v" type="monotone" stroke={color} strokeWidth={1.25} fill={color} fillOpacity={0.08} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
