import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { SystemInfo } from '@/lib/types';
import { formatBytes, formatUptime } from '@/lib/utils';

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-3 py-2 text-[13px]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate">{children}</dd>
    </div>
  );
}

export function ServerInfoCard({ info, now }: { info?: SystemInfo; now: number }) {
  // Sunucu saati: agent'ın bildirdiği zaman + yerel geçen süre.
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sunucu bilgileri</CardTitle>
      </CardHeader>
      <CardContent className="py-1">
        {!info ? (
          <div className="space-y-3 py-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-4 w-full" />
            ))}
          </div>
        ) : (
          <dl className="divide-y">
            <Row label="IP adresi">
              <span className="font-mono">{[...info.ipv4, ...info.ipv6].join(', ') || '—'}</span>
            </Row>
            <Row label="Hostname">
              <span className="font-mono">{info.hostname}</span>
            </Row>
            <Row label="İşletim sistemi">
              <span className="capitalize">{info.platform}</span> {info.platformVersion}
            </Row>
            <Row label="Kernel">
              <span className="font-mono">{info.kernelVersion}</span> <span className="text-muted-foreground">({info.arch})</span>
            </Row>
            <Row label="CPU">
              <span title={info.cpuModel}>{info.cpuModel || '—'}</span>
            </Row>
            <Row label="Çekirdek">
              {info.cpuCores} çekirdek / {info.cpuThreads} iş parçacığı
            </Row>
            <Row label="RAM">{formatBytes(info.memoryTotal)}</Row>
            <Row label="Disk">{formatBytes(info.diskTotal)}</Row>
            <Row label="Çalışma süresi">{formatUptime(info.uptimeSeconds + Math.floor(now / 1000))}</Row>
            <Row label="Sistem saati">
              <ServerClock serverTime={info.serverTime} elapsedMs={now} timezone={info.timezone} />
            </Row>
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

function ServerClock({ serverTime, elapsedMs, timezone }: { serverTime: string; elapsedMs: number; timezone: string }) {
  const d = new Date(new Date(serverTime).getTime() + elapsedMs);
  return (
    <span className="font-mono tabular">
      {d.toLocaleString('tr-TR', { dateStyle: 'medium', timeStyle: 'medium' })} <span className="text-muted-foreground">{timezone}</span>
    </span>
  );
}
