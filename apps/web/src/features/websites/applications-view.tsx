'use client';
import { Boxes, Download, Play, Plus, RotateCw, Square } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Select } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import type { ApplicationItem } from '@/lib/types';
import { AppStatusBadge, formatBytes, TYPE_INFO } from './labels';
import { useApplications, useJob, useRuntimes, useWebsiteAction } from './queries';
import { useQueryClient } from '@tanstack/react-query';

export function ApplicationsView() {
  const apps = useApplications();
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Uygulamalar"
        description="Node.js ve Python uygulamaları systemd servisleri olarak çalışır ve Nginx üzerinden yayınlanır."
        actions={
          <Button asChild>
            <Link href="/websites?create=1">
              <Plus />
              Uygulama yayınla
            </Link>
          </Button>
        }
      />
      {apps.isError && <ErrorState message={errorMessage(apps.error)} onRetry={() => void apps.refetch()} />}
      {apps.isPending && <Skeleton className="h-48 w-full" />}
      {apps.data && apps.data.length === 0 && (
        <Card>
          <EmptyState
            icon={Boxes}
            title="Çalışan uygulama yok"
            description="Web Siteleri sayfasından Node.js veya Python türünde bir site oluşturduğunuzda burada görünür."
            action={
              <Button asChild>
                <Link href="/websites?create=1">
                  <Plus />
                  Uygulama yayınla
                </Link>
              </Button>
            }
          />
        </Card>
      )}
      {apps.data && apps.data.length > 0 && (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <TR>
                <TH>Uygulama</TH>
                <TH>Çalışma ortamı</TH>
                <TH>Port</TH>
                <TH>Bellek</TH>
                <TH>Durum</TH>
                <TH className="text-right">İşlemler</TH>
              </TR>
            </THead>
            <TBody>
              {apps.data.map((a) => (
                <AppRow key={a.websiteId} a={a} />
              ))}
            </TBody>
          </Table>
        </Card>
      )}
      <RuntimesCard />
    </PageContainer>
  );
}

function AppRow({ a }: { a: ApplicationItem }) {
  const [confirmStop, setConfirmStop] = useState(false);
  const action = useWebsiteAction(
    (act: 'start' | 'stop' | 'restart') => api(`/websites/${a.websiteId}/app/${act}`, { method: 'POST' }),
    (_r) => 'İşlem tamamlandı.',
  );
  const info = TYPE_INFO[a.type];
  const running = a.status === 'RUNNING';
  return (
    <TR>
      <TD>
        <Link href={`/websites/${a.websiteId}?tab=app`} className="font-medium hover:underline">
          {a.displayName}
        </Link>
        <div className="font-mono text-[11px] text-muted-foreground">{a.startCommand}</div>
      </TD>
      <TD className="text-[13px]">
        <span className="inline-flex items-center gap-1.5">
          <info.icon className="size-3.5 text-muted-foreground" />
          <span className="font-mono text-xs">{a.runtimeId}</span>
        </span>
      </TD>
      <TD className="font-mono text-xs text-muted-foreground">{a.port}</TD>
      <TD className="text-[13px] text-muted-foreground">{a.live?.memoryBytes ? formatBytes(a.live.memoryBytes) : '—'}</TD>
      <TD>
        {a.configured ? <AppStatusBadge status={a.status} /> : <Badge>Dağıtılmadı</Badge>}
        {a.error && <div className="max-w-56 truncate text-xs text-danger" title={a.error}>{a.error}</div>}
      </TD>
      <TD className="text-right">
        <div className="inline-flex gap-1">
          {a.configured &&
            (running ? (
              <>
                <Button variant="ghost" size="icon-sm" aria-label="Yeniden başlat" title="Yeniden başlat" disabled={action.isPending} onClick={() => action.mutate('restart')}>
                  <RotateCw />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label="Durdur" title="Durdur" disabled={action.isPending} onClick={() => setConfirmStop(true)}>
                  <Square />
                </Button>
              </>
            ) : (
              <Button variant="ghost" size="icon-sm" aria-label="Başlat" title="Başlat" disabled={action.isPending} onClick={() => action.mutate('start')}>
                <Play />
              </Button>
            ))}
        </div>
        <ConfirmDialog
          open={confirmStop}
          onOpenChange={setConfirmStop}
          title="Uygulama durdurulsun mu?"
          description={`${a.displayName} adresi uygulama yeniden başlatılana kadar 502 hatası verir.`}
          confirmLabel="Durdur"
          loading={action.isPending}
          onConfirm={() => action.mutate('stop', { onSuccess: () => setConfirmStop(false) })}
        />
      </TD>
    </TR>
  );
}

const NODE_MAJORS = [24, 22, 20];

function RuntimesCard() {
  const rts = useRuntimes();
  const qc = useQueryClient();
  const [major, setMajor] = useState(22);
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const install = useWebsiteAction((m: number) => api<{ jobId: string }>('/runtimes/node', { method: 'POST', body: { major: m } }), null);
  const state = job.data?.state;
  useEffect(() => {
    if (state === 'succeeded') {
      toast.success(`Node.js ${major} kuruldu.`);
      void qc.invalidateQueries({ queryKey: ['runtimes'] });
    } else if (state === 'failed') {
      toast.error(job.data?.error ?? 'Node.js kurulamadı.', { duration: 12_000 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);
  const busy = install.isPending || state === 'running';

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>Çalışma ortamları</CardTitle>
          <CardDescription>
            Panel tarafından kurulan Node.js sürümleri <span className="font-mono">/opt/orion/runtimes</span> altında tutulur ve nodejs.org'un yayınladığı SHA-256 özetiyle
            doğrulanır. Python sürümleri sistemden algılanır.
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Select className="w-32" value={major} onChange={(e) => setMajor(Number(e.target.value))} disabled={busy} aria-label="Node.js sürümü">
            {NODE_MAJORS.map((m) => (
              <option key={m} value={m}>
                Node.js {m}
              </option>
            ))}
          </Select>
          <Button size="sm" variant="secondary" loading={busy} onClick={() => install.mutate(major, { onSuccess: (r) => setJobId(r.jobId) })}>
            <Download />
            Kur
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {rts.isError ? (
          <p className="text-[13px] text-danger">{errorMessage(rts.error)}</p>
        ) : !rts.data ? (
          <Skeleton className="h-16" />
        ) : (
          <div className="flex flex-wrap gap-2">
            {rts.data.runtimes.map((r) => (
              <span key={r.id} className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs" title={r.binDir}>
                <span className="font-medium">{r.label}</span>
                {!r.managed && <span className="text-muted-foreground">sistem</span>}
              </span>
            ))}
            {rts.data.php.map((p) => (
              <span key={p.version} className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
                <span className="font-medium">PHP {p.version}</span>
                <span className={p.running ? 'text-success' : 'text-muted-foreground'}>{p.running ? 'çalışıyor' : 'durdu'}</span>
              </span>
            ))}
            {!rts.data.runtimes.length && !rts.data.php.length && <span className="text-[13px] text-muted-foreground">Kurulu çalışma ortamı bulunamadı.</span>}
          </div>
        )}
        {job.data && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-surface-2 p-3 font-mono text-xs">{job.data.log || 'Başlatılıyor…'}</pre>
        )}
      </CardContent>
    </Card>
  );
}
