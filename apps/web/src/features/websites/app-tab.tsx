'use client';
import { Play, RefreshCw, RotateCw, Search, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, Switch } from '@/components/ui/switch';
import { api, errorMessage } from '@/lib/api';
import type { WebsiteItem } from '@/lib/types';
import { formatDateTime } from '../hosting/format';
import { AppStatusBadge, formatBytes } from './labels';
import { useAppLogs, useAppStatus, useWebsiteAction } from './queries';

export function AppTab({ w }: { w: WebsiteItem }) {
  const app = w.application!;
  const status = useAppStatus(w.id, app.configured);
  const s = status.data;
  const [confirmStop, setConfirmStop] = useState(false);
  const action = useWebsiteAction(
    (a: 'start' | 'stop' | 'restart') => api(`/websites/${w.id}/app/${a}`, { method: 'POST' }),
    null,
  );
  const run = (a: 'start' | 'stop' | 'restart') =>
    action.mutate(a, {
      onSuccess: () => {
        setConfirmStop(false);
        void status.refetch();
      },
    });
  const running = s?.status === 'RUNNING';

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              Süreç {s ? <AppStatusBadge status={s.status} /> : <AppStatusBadge status={app.status} />}
            </CardTitle>
            <CardDescription>
              systemd servisi <span className="font-mono">{app.serviceName}.service</span> site kullanıcısıyla çalışır, çökerse otomatik yeniden başlatılır ve
              sunucu açılışında başlar.
            </CardDescription>
          </div>
          <div className="flex gap-2">
            {running ? (
              <>
                <Button variant="secondary" size="sm" loading={action.isPending && action.variables === 'restart'} disabled={action.isPending} onClick={() => run('restart')}>
                  <RotateCw />
                  Yeniden başlat
                </Button>
                <Button variant="secondary" size="sm" disabled={action.isPending} onClick={() => setConfirmStop(true)}>
                  <Square />
                  Durdur
                </Button>
              </>
            ) : (
              <Button size="sm" disabled={!app.configured || action.isPending} loading={action.isPending && action.variables === 'start'} onClick={() => run('start')}>
                <Play />
                Başlat
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {!app.configured ? (
            <p className="text-[13px] text-muted-foreground">Uygulama henüz dağıtılmadı. Dosyaları yükleyip Dağıt düğmesine basın.</p>
          ) : status.isError ? (
            <p className="text-[13px] text-danger">{errorMessage(status.error)}</p>
          ) : (
            <dl className="grid gap-3 text-[13px] sm:grid-cols-3 lg:grid-cols-6">
              <Stat label="Durum" value={s ? `${s.activeState} (${s.subState})` : '…'} mono />
              <Stat label="PID" value={s?.mainPid ? String(s.mainPid) : '—'} mono />
              <Stat label="Bellek" value={s?.memoryBytes ? formatBytes(s.memoryBytes) : '—'} />
              <Stat label="Başlangıç" value={s?.since ? formatDateTime(s.since) : '—'} />
              <Stat label="Yeniden başlatma" value={s ? String(s.restarts) : '—'} />
              <Stat label="Port" value={`127.0.0.1:${app.port}`} mono />
            </dl>
          )}
        </CardContent>
      </Card>
      {app.configured && <LogsCard id={w.id} />}
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="Uygulama durdurulsun mu?"
        description={`${w.displayName} adresi uygulama yeniden başlatılana kadar 502 hatası verir.`}
        confirmLabel="Durdur"
        loading={action.isPending}
        onConfirm={() => run('stop')}
      />
    </div>
  );
}

function LogsCard({ id }: { id: string }) {
  const [lines, setLines] = useState(300);
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState('');
  const logs = useAppLogs(id, lines, true, follow);
  const pre = useRef<HTMLPreElement>(null);
  const shown = useMemo(() => {
    const text = logs.data ?? '';
    if (!filter.trim()) return text;
    const f = filter.toLowerCase();
    return text
      .split('\n')
      .filter((l) => l.toLowerCase().includes(f))
      .join('\n');
  }, [logs.data, filter]);
  useEffect(() => {
    if (follow && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [shown, follow]);

  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b">
        <div className="space-y-1">
          <CardTitle>Uygulama logları</CardTitle>
          <CardDescription>journald üzerinden; stdout ve stderr çıktıları.</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-7 w-44 pl-7 text-xs" placeholder="Filtrele" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          <Select className="h-7 w-28 text-xs" value={lines} onChange={(e) => setLines(Number(e.target.value))} aria-label="Satır sayısı">
            {[100, 300, 1000, 5000].map((n) => (
              <option key={n} value={n}>
                Son {n}
              </option>
            ))}
          </Select>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Switch checked={follow} onCheckedChange={setFollow} aria-label="Canlı takip" /> Canlı
          </label>
          <Button variant="ghost" size="icon-sm" aria-label="Yenile" onClick={() => void logs.refetch()}>
            <RefreshCw className={logs.isFetching ? 'animate-spin' : ''} />
          </Button>
        </div>
      </CardHeader>
      {logs.isError ? (
        <p className="p-4 text-[13px] text-danger">{errorMessage(logs.error)}</p>
      ) : (
        <pre ref={pre} className="h-[26rem] overflow-auto whitespace-pre-wrap break-all bg-surface-2 p-4 font-mono text-xs leading-relaxed">
          {logs.isPending ? 'Yükleniyor…' : shown || (filter ? 'Eşleşen satır yok.' : 'Log kaydı yok.')}
        </pre>
      )}
    </Card>
  );
}

function Stat({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={mono ? 'font-mono text-xs' : ''}>{value}</dd>
    </div>
  );
}
