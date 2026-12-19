'use client';
import { useQuery } from '@tanstack/react-query';
import { Cpu, HardDrive, Power } from 'lucide-react';
import { useState } from 'react';
import { PageContainer, PageHeader } from '@/components/page-header';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { useLiveMetrics } from '@/hooks/use-live-metrics';
import { api, errorMessage } from '@/lib/api';
import type { DiskUsage, ProcessInfo, SystemInfo } from '@/lib/types';
import { cn, formatBytes, formatPercent } from '@/lib/utils';
import { RebootDialog } from './reboot-dialog';

function Meter({ value }: { value: number }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className={cn('h-full rounded-full', value >= 90 ? 'bg-danger' : value >= 75 ? 'bg-warning' : 'bg-foreground/70')}
        style={{ width: `${Math.min(100, value)}%` }}
      />
    </div>
  );
}

export function ServerView() {
  const [sortBy, setSortBy] = useState<'cpu' | 'memory'>('cpu');
  const [rebootOpen, setRebootOpen] = useState(false);
  const info = useQuery({ queryKey: ['system-info'], queryFn: () => api<SystemInfo>('/system/info') });
  const disks = useQuery({ queryKey: ['system-disks'], queryFn: () => api<DiskUsage[]>('/system/disks'), refetchInterval: 30_000 });
  const procs = useQuery({
    queryKey: ['system-processes', sortBy],
    queryFn: () => api<{ total: number; items: ProcessInfo[] }>(`/system/processes?sortBy=${sortBy}&limit=40`),
    refetchInterval: 5000,
  });
  const { latest } = useLiveMetrics();

  return (
    <PageContainer>
      <PageHeader
        title="Sunucu"
        description="Donanım, disk bölümleri ve çalışan süreçler."
        actions={
          <Button variant="danger-outline" onClick={() => setRebootOpen(true)} disabled={!info.data}>
            <Power />
            Yeniden başlat
          </Button>
        }
      />
      {info.data && <RebootDialog hostname={info.data.hostname} open={rebootOpen} onOpenChange={setRebootOpen} />}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Cpu className="size-4 text-muted-foreground" /> İşlemci
            </CardTitle>
            <span className="text-xs text-muted-foreground">{info.data ? `${info.data.cpuThreads} iş parçacığı` : ''}</span>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="text-[13px]">{info.data?.cpuModel ?? <Skeleton className="h-4 w-64" />}</div>
            {latest ? (
              <div className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
                {latest.perCpu.map((v, i) => (
                  <div key={i} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">cpu{i}</span>
                      <span className="font-mono tabular">{formatPercent(v, 0)}</span>
                    </div>
                    <Meter value={v} />
                  </div>
                ))}
              </div>
            ) : (
              <Skeleton className="h-12 w-full" />
            )}
            {latest && (
              <div className="flex gap-6 border-t pt-3 text-xs text-muted-foreground">
                <span>
                  Yük ortalaması <span className="font-mono text-foreground tabular">{latest.load1.toFixed(2)} / {latest.load5.toFixed(2)} / {latest.load15.toFixed(2)}</span>
                </span>
                <span>
                  Swap <span className="font-mono text-foreground tabular">{formatBytes(latest.swapUsed)} / {formatBytes(latest.swapTotal)}</span>
                </span>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HardDrive className="size-4 text-muted-foreground" /> Diskler
            </CardTitle>
            {latest && (
              <span className="font-mono text-xs text-muted-foreground tabular">
                Okuma {formatBytes(latest.diskReadBytesPerSec)}/s · Yazma {formatBytes(latest.diskWriteBytesPerSec)}/s
              </span>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {disks.isError && <ErrorState message={errorMessage(disks.error)} onRetry={() => void disks.refetch()} />}
            {!disks.data && !disks.isError && <Skeleton className="h-16 w-full" />}
            {disks.data?.map((d) => (
              <div key={d.mountpoint} className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="font-mono">{d.mountpoint}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {d.device} · {d.fstype}
                  </span>
                  <span className="ml-auto whitespace-nowrap font-mono text-xs tabular">
                    {formatBytes(d.used)} / {formatBytes(d.total)} ({formatPercent(d.usedPercent, 0)})
                  </span>
                </div>
                <Meter value={d.usedPercent} />
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-3">
        <CardHeader>
          <CardTitle>Çalışan süreçler {procs.data && <span className="font-normal text-muted-foreground">({procs.data.total})</span>}</CardTitle>
          <div className="flex rounded-md border p-0.5">
            {(['cpu', 'memory'] as const).map((k) => (
              <button
                key={k}
                onClick={() => setSortBy(k)}
                className={cn('rounded-sm px-2 py-0.5 text-xs transition-colors', sortBy === k ? 'bg-muted font-medium' : 'text-muted-foreground hover:text-foreground')}
              >
                {k === 'cpu' ? 'CPU' : 'Bellek'}
              </button>
            ))}
          </div>
        </CardHeader>
        {procs.isError ? (
          <CardContent>
            <ErrorState message={errorMessage(procs.error)} onRetry={() => void procs.refetch()} />
          </CardContent>
        ) : (
          <Table>
            <THead>
              <tr>
                <TH className="w-20">PID</TH>
                <TH>Süreç</TH>
                <TH>Kullanıcı</TH>
                <TH className="text-right">CPU</TH>
                <TH className="text-right">Bellek</TH>
                <TH className="hidden xl:table-cell">Komut</TH>
              </tr>
            </THead>
            <TBody>
              {!procs.data
                ? Array.from({ length: 8 }).map((_, i) => (
                    <TR key={i}>
                      <TD colSpan={6}>
                        <Skeleton className="h-4 w-full" />
                      </TD>
                    </TR>
                  ))
                : procs.data.items.map((p) => (
                    <TR key={p.pid}>
                      <TD className="font-mono text-xs text-muted-foreground tabular">{p.pid}</TD>
                      <TD className="font-medium">{p.name}</TD>
                      <TD className="text-muted-foreground">{p.user || '—'}</TD>
                      <TD className="text-right font-mono tabular">{formatPercent(p.cpuPercent)}</TD>
                      <TD className="text-right font-mono tabular">{formatBytes(p.rss)}</TD>
                      <TD className="hidden max-w-md truncate font-mono text-xs text-muted-foreground xl:table-cell" title={p.command}>
                        {p.command}
                      </TD>
                    </TR>
                  ))}
            </TBody>
          </Table>
        )}
      </Card>
    </PageContainer>
  );
}
