'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, FileText, MoreHorizontal, Play, RefreshCw, RotateCw, Square } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import type { ServiceStatus } from '@/lib/types';
import { formatBytes } from '@/lib/utils';
import { LogViewer } from '../logs/log-viewer';

type Action = 'start' | 'stop' | 'restart' | 'reload';
const actionLabels: Record<Action, string> = { start: 'başlatıldı', stop: 'durduruldu', restart: 'yeniden başlatıldı', reload: 'yeniden yüklendi' };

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
  const qc = useQueryClient();
  const [confirmStop, setConfirmStop] = useState<ServiceStatus | null>(null);
  const [logsFor, setLogsFor] = useState<string | null>(null);
  const action = useMutation({
    mutationFn: ({ name, action }: { name: string; action: Action }) =>
      api<{ service: ServiceStatus; message?: string }>(`/system/services/${encodeURIComponent(name)}/${action}`, { method: 'POST' }),
    onSuccess: (r, v) => {
      toast.success(r.message ?? `${v.name} ${actionLabels[v.action]}.`);
      setConfirmStop(null);
      void qc.invalidateQueries({ queryKey: ['services'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const run = (name: string, a: Action) => action.mutate({ name, action: a });

  return (
    <PageContainer>
      <PageHeader
        title="Servisler"
        description="Panelin izlediği systemd servisleri. Nginx, SSH ve PHP-FPM yeniden başlatılmadan önce yapılandırmaları test edilir."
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
                <TH className="w-12" />
              </tr>
            </THead>
            <TBody>
              {!q.data &&
                Array.from({ length: 6 }).map((_, i) => (
                  <TR key={i}>
                    <TD colSpan={7}>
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
                  <TD className="text-right">
                    {s.installed && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label={`${s.name} işlemleri`} loading={action.isPending && action.variables?.name === s.name}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {s.activeState === 'active' ? (
                            <>
                              <DropdownMenuItem onSelect={() => run(s.name, 'restart')}>
                                <RotateCw />
                                Yeniden başlat
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => run(s.name, 'reload')}>
                                <RefreshCw />
                                Yapılandırmayı yeniden yükle
                              </DropdownMenuItem>
                            </>
                          ) : (
                            <DropdownMenuItem onSelect={() => run(s.name, 'start')}>
                              <Play />
                              Başlat
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onSelect={() => setLogsFor(s.name)}>
                            <FileText />
                            Logları görüntüle
                          </DropdownMenuItem>
                          {s.activeState === 'active' && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem disabled={s.critical} className="text-danger" onSelect={() => setConfirmStop(s)}>
                                <Square />
                                {s.critical ? 'Durdurulamaz (kritik servis)' : 'Durdur'}
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
          {q.data?.length === 0 && <EmptyState icon={Activity} title="İzlenen servis yok" description="Agent yapılandırmasındaki servis listesi boş." />}
        </Card>
      )}
      <ConfirmDialog
        open={!!confirmStop}
        onOpenChange={(o) => !o && setConfirmStop(null)}
        title={`${confirmStop?.name ?? ''} durdurulsun mu?`}
        description="Servis durdurulduğunda ona bağlı siteler ve uygulamalar çalışmayı bırakabilir. Sunucu yeniden başladığında servis açılışta etkinse tekrar başlar."
        confirmLabel="Durdur"
        loading={action.isPending}
        onConfirm={() => confirmStop && run(confirmStop.name, 'stop')}
      />
      <Dialog open={!!logsFor} onOpenChange={(o) => !o && setLogsFor(null)}>
        <DialogContent className="max-w-6xl">
          <DialogHeader>
            <DialogTitle>{logsFor} logları</DialogTitle>
            <DialogDescription>systemd günlüğü (journalctl). Yeni satırlar canlı eklenir.</DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5">{logsFor && <LogViewer url={`/system/services/${encodeURIComponent(logsFor)}/logs`} />}</div>
        </DialogContent>
      </Dialog>
    </PageContainer>
  );
}
