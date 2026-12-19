'use client';
import { useQuery } from '@tanstack/react-query';
import { PageContainer, PageHeader } from '@/components/page-header';
import { ErrorState } from '@/components/states';
import { Badge, StatusDot } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useLiveMetrics } from '@/hooks/use-live-metrics';
import { useTick } from '@/hooks/use-tick';
import { api, errorMessage } from '@/lib/api';
import type { DashboardSummary, SystemInfo } from '@/lib/types';
import { formatBytes, formatPercent, formatRate } from '@/lib/utils';
import { NetworkChart, UsageChart } from './charts';
import { MetricTile } from './metric-tile';
import { QuickActions } from './quick-actions';
import { ServerInfoCard } from './server-info-card';
import { SummaryCard } from './summary-card';

const SPARK_POINTS = 60;

export function DashboardView() {
  const info = useQuery({ queryKey: ['system-info'], queryFn: () => api<SystemInfo>('/system/info'), staleTime: 5 * 60_000 });
  const summary = useQuery({ queryKey: ['dashboard-summary'], queryFn: () => api<DashboardSummary>('/dashboard/summary'), refetchInterval: 60_000 });
  const { samples, latest, state, error } = useLiveMetrics();
  const now = useTick(1000);
  const elapsed = info.dataUpdatedAt ? now - info.dataUpdatedAt : 0;
  const spark = samples.slice(-SPARK_POINTS);
  const waiting = !latest;

  return (
    <PageContainer>
      <PageHeader
        title="Dashboard"
        description={info.data ? `${info.data.hostname} · ${info.data.platform} ${info.data.platformVersion}` : 'Sunucunun genel durumu'}
        actions={
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <StatusDot tone={state === 'live' ? 'success' : state === 'error' ? 'danger' : 'neutral'} pulse={state === 'live'} />
            {state === 'live' ? 'Canlı' : state === 'error' ? 'Bağlantı yok' : 'Bağlanıyor…'}
          </div>
        }
      />

      {info.isError && <ErrorState className="mb-4" message={errorMessage(info.error)} onRetry={() => void info.refetch()} />}
      {state === 'error' && error && <ErrorState className="mb-4" message={error} />}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricTile
          label="CPU"
          loading={waiting}
          value={latest ? formatPercent(latest.cpuPercent) : '—'}
          sub={latest ? `Yük ${latest.load1.toFixed(2)} · ${latest.load5.toFixed(2)} · ${latest.load15.toFixed(2)}` : ''}
          percent={latest?.cpuPercent}
          series={spark.map((s) => s.cpuPercent)}
        />
        <MetricTile
          label="Bellek"
          loading={waiting}
          value={latest ? formatPercent(latest.memPercent) : '—'}
          sub={latest ? `${formatBytes(latest.memUsed)} / ${formatBytes(latest.memTotal)}` : ''}
          percent={latest?.memPercent}
          series={spark.map((s) => s.memPercent)}
          color="var(--chart-2)"
        />
        <MetricTile
          label="Disk (/)"
          loading={waiting}
          value={latest ? formatPercent(latest.diskPercent) : '—'}
          sub={latest ? `${formatBytes(latest.diskUsed)} / ${formatBytes(latest.diskTotal)}` : ''}
          percent={latest?.diskPercent}
        />
        <MetricTile
          label="Ağ trafiği"
          loading={waiting}
          value={latest ? formatRate(latest.netRxBytesPerSec + latest.netTxBytesPerSec) : '—'}
          sub={latest ? `↓ ${formatRate(latest.netRxBytesPerSec)}  ↑ ${formatRate(latest.netTxBytesPerSec)}` : ''}
          series={spark.map((s) => s.netRxBytesPerSec + s.netTxBytesPerSec)}
          color="var(--chart-3)"
        />
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>CPU ve bellek</CardTitle>
            <Badge>Son 30 dk</Badge>
          </CardHeader>
          <CardContent>
            <UsageChart samples={samples} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Ağ</CardTitle>
            {latest && (
              <span className="font-mono text-xs text-muted-foreground tabular">
                Toplam ↓ {formatBytes(latest.netRxTotal)} ↑ {formatBytes(latest.netTxTotal)}
              </span>
            )}
          </CardHeader>
          <CardContent>
            <NetworkChart samples={samples} />
          </CardContent>
        </Card>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[1.4fr_1fr_1fr]">
        <ServerInfoCard info={info.data} now={elapsed} />
        <SummaryCard data={summary.data} />
        <QuickActions hostname={info.data?.hostname} />
      </div>
    </PageContainer>
  );
}
