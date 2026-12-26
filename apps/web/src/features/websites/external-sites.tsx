'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightLeft, ExternalLink, FolderOpen, Lock, Server } from 'lucide-react';
import { ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import type { ExternalSiteItem } from '@/lib/types';

function useExternalSites() {
  return useQuery({
    queryKey: ['external-sites'],
    queryFn: () => api<{ items: ExternalSiteItem[] }>('/hosting/external-sites').then((r) => r.items),
    refetchInterval: 60_000,
  });
}

function ServiceState({ site }: { site: ExternalSiteItem }) {
  if (!site.service) return <span className="text-[13px] text-muted-foreground">—</span>;
  const tone = site.serviceState === 'active' ? 'success' : site.serviceState === 'failed' ? 'danger' : site.serviceState ? 'warning' : 'neutral';
  const label =
    site.serviceState === 'active' ? 'Çalışıyor' : site.serviceState === 'failed' ? 'Hata' : site.serviceState === 'inactive' ? 'Durdu' : (site.serviceState ?? 'Bilinmiyor');
  return (
    <div>
      <Badge tone={tone} dot>
        {label}
      </Badge>
      <div className="mt-1 font-mono text-[11px] text-muted-foreground">{site.service}</div>
    </div>
  );
}

function CertState({ site }: { site: ExternalSiteItem }) {
  if (!site.https) return <Badge tone="warning">HTTPS yok</Badge>;
  if (site.certDaysLeft === null) return <Badge>HTTPS</Badge>;
  const tone = site.certDaysLeft < 0 ? 'danger' : site.certDaysLeft < 14 ? 'warning' : 'success';
  const text = site.certDaysLeft < 0 ? 'Süresi doldu' : `${site.certDaysLeft} gün`;
  return (
    <Badge tone={tone}>
      <Lock className="size-3" />
      {text}
    </Badge>
  );
}

function Target({ site }: { site: ExternalSiteItem }) {
  if (site.kind === 'proxy')
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px]">
        <Server className="size-3.5 text-muted-foreground" />
        Uygulama{site.port ? <span className="font-mono text-xs text-muted-foreground">:{site.port}</span> : null}
      </span>
    );
  if (site.kind === 'static')
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px]" title={site.root}>
        <FolderOpen className="size-3.5 text-muted-foreground" />
        Statik
        <span className="max-w-[220px] truncate font-mono text-xs text-muted-foreground">{site.root}</span>
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
      <ArrowRightLeft className="size-3.5" />
      Yönlendirme
    </span>
  );
}

/** Panel kurulmadan önce elle yapılandırılmış siteler: yalnızca görüntüleme. */
export function ExternalSites() {
  const list = useExternalSites();
  return (
    <Card className="mt-6 overflow-hidden">
      <CardHeader>
        <CardTitle>Mevcut siteler</CardTitle>
        <CardDescription>
          Sunucuda panel dışında kurulmuş siteler. Salt okunurdur: panel bu sitelerin dosyalarına, Nginx ayarlarına veya sertifikalarına dokunmaz. Bu adresleri panele yeni site ya da alan adı olarak eklemeyin.
        </CardDescription>
      </CardHeader>
      {list.isError && <ErrorState message={errorMessage(list.error)} onRetry={() => void list.refetch()} />}
      {list.isPending && <Skeleton className="m-4 h-40" />}
      {list.data && list.data.length === 0 && <p className="px-6 pb-6 text-[13px] text-muted-foreground">Panel dışında kurulmuş site bulunamadı.</p>}
      {list.data && list.data.length > 0 && (
        <Table>
          <THead>
            <TR>
              <TH>Adres</TH>
              <TH>Tür</TH>
              <TH>Servis</TH>
              <TH>SSL</TH>
              <TH>Yapılandırma</TH>
            </TR>
          </THead>
          <TBody>
            {list.data.map((s) => (
              <TR key={s.hostname}>
                <TD>
                  <a
                    href={`${s.https ? 'https' : 'http'}://${s.hostname}`}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1 font-medium hover:underline"
                  >
                    {s.hostname}
                    <ExternalLink className="size-3 text-muted-foreground" />
                  </a>
                  {s.aliases.length > 0 && <div className="text-[11px] text-muted-foreground">{s.aliases.join(', ')}</div>}
                </TD>
                <TD>
                  <Target site={s} />
                </TD>
                <TD>
                  <ServiceState site={s} />
                </TD>
                <TD>
                  <CertState site={s} />
                </TD>
                <TD className="font-mono text-[11px] text-muted-foreground">{s.configFile}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}
