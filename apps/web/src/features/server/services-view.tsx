'use client';
import { useQuery } from '@tanstack/react-query';
import { Activity, RotateCw } from 'lucide-react';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import type { ServiceStatus } from '@/lib/types';
import { formatBytes } from '@/lib/utils';

function StateBadge({ s }: { s: ServiceStatus }) {
  if (!s.installed) return <Badge>Kurulu değil</Badge>;
  if (s.activeState === 'active') return <Badge tone="success" dot>Çalışıyor</Badge>;
  if (s.activeState === 'failed') return <Badge tone="danger" dot>Hata</Badge>;
  if (s.activeState === 'activating' || s.activeState === 'reloading') return <Badge tone="warning" dot>Başlatılıyor</Badge>;
  return <Badge dot>Durduruldu</Badge>;
}

export function ServicesView() {
  const q = useQuery({ queryKey: ['services'], queryFn: () => api<ServiceStatus[]>('/system/services'), refetchInterval: 15_000 });
  const installed = q.data?.filter((s) => s.installed) ?? [];
  const missing = q.data?.filter((s) => !s.installed) ?? [];

  return (
    <PageContainer>
      <PageHeader
        title="Servisler"
        description="Panelin izlediği systemd servisleri. Başlatma, durdurma ve log görüntüleme Faz 4'te eklenecek."
        actions={
          <Button variant="secondary" onClick={() => void q.refetch()} loading={q.isFetching}>
            <RotateCw />
            Yenile
          </Button>
        }
      />
      {q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <tr>
                <TH>Servis</TH>
                <TH>Durum</TH>
                <TH>Açılışta</TH>
                <TH className="text-right">PID</TH>
                <TH className="text-right">Bellek</TH>
                <TH className="hidden lg:table-cell">Başlangıç</TH>
              </tr>
            </THead>
            <TBody>
              {!q.data &&
                Array.from({ length: 6 }).map((_, i) => (
                  <TR key={i}>
                    <TD colSpan={6}>
                      <Skeleton className="h-4 w-full" />
                    </TD>
                  </TR>
                ))}
              {[...installed, ...missing].map((s) => (
                <TR key={s.name} className={s.installed ? '' : 'opacity-60'}>
                  <TD>
                    <div className="font-mono text-[13px]">{s.name}</div>
                    <div className="text-xs text-muted-foreground">{s.description}</div>
                  </TD>
                  <TD>
                    <StateBadge s={s} />
                  </TD>
                  <TD className="text-muted-foreground">{s.installed ? (s.enabled === 'enabled' ? 'Etkin' : s.enabled || '—') : '—'}</TD>
                  <TD className="text-right font-mono text-xs tabular">{s.mainPid || '—'}</TD>
                  <TD className="text-right font-mono text-xs tabular">{s.memoryBytes ? formatBytes(s.memoryBytes) : '—'}</TD>
                  <TD className="hidden text-xs text-muted-foreground lg:table-cell">{s.since || '—'}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
          {q.data?.length === 0 && <EmptyState icon={Activity} title="İzlenen servis yok" description="Agent yapılandırmasındaki servis listesi boş." />}
        </Card>
      )}
    </PageContainer>
  );
}
