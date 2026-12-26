'use client';
import { RefreshCw, Settings2, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import type { SslListItem } from '@/lib/types';
import { SiteStatusBadge, SslBadge, daysLeft } from './badges';
import { Certificates } from './certificates';
import { Notice } from './dns-card';
import { formatDate } from './format';
import { sitePath, useSiteAction, useSslList } from './queries';

export function SslView() {
  const ssl = useSslList();
  const settings = ssl.data?.settings;
  const items = ssl.data?.items ?? [];
  const counts = {
    active: items.filter((i) => i.sslStatus === 'ACTIVE').length,
    expiring: items.filter((i) => i.sslStatus === 'EXPIRING' || i.sslStatus === 'EXPIRED').length,
    none: items.filter((i) => i.sslStatus === 'NONE' || i.sslStatus === 'FAILED').length,
  };

  return (
    <PageContainer>
      <PageHeader
        title="SSL Sertifikaları"
        description="Let's Encrypt sertifikaları. Otomatik yenileme açık sertifikalar bitişe 30 gün kala yenilenir."
        actions={
          <Button variant="secondary" asChild>
            <Link href="/settings?tab=ssl">
              <Settings2 />
              SSL ayarları
            </Link>
          </Button>
        }
      />
      {ssl.isError && <ErrorState message={errorMessage(ssl.error)} onRetry={() => void ssl.refetch()} />}
      {ssl.isPending && <Skeleton className="h-64 w-full" />}
      {ssl.data && (
        <div className="space-y-4">
          {settings && !settings.email && (
            <Notice>
              Sertifika oluşturmak için Let&apos;s Encrypt bildirim e-postası gerekli.{' '}
              <Link href="/settings?tab=ssl" className="font-medium text-foreground underline underline-offset-2">
                E-posta adresi ekle
              </Link>
            </Notice>
          )}
          {settings?.staging && <Notice>Test (staging) modu açık. Yeni sertifikalar tarayıcılarda güvenilir görünmez.</Notice>}
          {items.length === 0 ? (
            <Card>
              <EmptyState
                icon={ShieldCheck}
                title="Panelden eklenen site yok"
                description="SSL sertifikası oluşturmak için önce bir alan adı ekleyin."
                action={
                  <Button asChild>
                    <Link href="/domains?add=1">Alan adı ekle</Link>
                  </Button>
                }
              />
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-3 divide-x rounded-lg border bg-card text-[13px]">
                <Stat label="Geçerli" value={counts.active} />
                <Stat label="Süresi dolan / dolmak üzere" value={counts.expiring} warn={counts.expiring > 0} />
                <Stat label="Sertifikasız" value={counts.none} />
              </div>
              <Card className="overflow-hidden">
                <Table>
                  <THead>
                    <TR>
                      <TH>Site</TH>
                      <TH>Durum</TH>
                      <TH>Sertifika</TH>
                      <TH>Bitiş</TH>
                      <TH>Otomatik yenileme</TH>
                      <TH>HTTPS yönlendirme</TH>
                      <TH className="w-28" />
                    </TR>
                  </THead>
                  <TBody>
                    {items.map((i) => (
                      <SslRow key={`${i.kind}-${i.id}`} item={i} />
                    ))}
                  </TBody>
                </Table>
              </Card>
            </>
          )}
        </div>
      )}
      <Certificates />
    </PageContainer>
  );
}

function Stat({ label, value, warn }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={warn ? 'text-lg font-semibold tabular-nums text-warning' : 'text-lg font-semibold tabular-nums'}>{value}</div>
    </div>
  );
}

function SslRow({ item }: { item: SslListItem }) {
  const base = `/ssl/${item.kind}/${item.id}`;
  const cert = item.certificate;
  const hasCert = !!cert?.expiresAt && item.sslStatus !== 'FAILED';
  const renew = useSiteAction(() => api(`${base}/renew`, { method: 'POST' }), `${item.displayName} sertifikası yenilendi.`);
  const left = daysLeft(cert?.expiresAt ?? null);
  return (
    <TR>
      <TD>
        <Link href={`${sitePath(item.kind, item.id)}#ssl`} className="font-medium hover:underline">
          {item.displayName}
        </Link>
        <div className="text-xs text-muted-foreground">{item.kind === 'domain' ? 'Alan adı' : 'Alt alan adı'}</div>
      </TD>
      <TD>
        <SiteStatusBadge status={item.siteStatus} />
      </TD>
      <TD>
        <SslBadge status={item.sslStatus} staging={cert?.staging} />
        {cert?.lastError && <div className="mt-1 max-w-72 truncate text-xs text-danger" title={cert.lastError}>{cert.lastError}</div>}
      </TD>
      <TD className="whitespace-nowrap text-[13px]">
        {hasCert ? (
          <>
            {formatDate(cert.expiresAt)}
            {left !== null && <div className="text-xs text-muted-foreground">{left >= 0 ? `${left} gün` : 'doldu'}</div>}
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TD>
      <TD className="text-[13px] text-muted-foreground">{hasCert ? (cert.autoRenew ? 'Açık' : 'Kapalı') : '—'}</TD>
      <TD className="text-[13px] text-muted-foreground">{hasCert ? (item.forceHttps ? 'Açık' : 'Kapalı') : '—'}</TD>
      <TD className="text-right">
        {hasCert ? (
          <Button variant="secondary" size="sm" onClick={() => renew.mutate()} loading={renew.isPending}>
            <RefreshCw />
            Yenile
          </Button>
        ) : (
          <Button variant="secondary" size="sm" asChild>
            <Link href={`${sitePath(item.kind, item.id)}#ssl`}>
              <ShieldCheck />
              Oluştur
            </Link>
          </Button>
        )}
      </TD>
    </TR>
  );
}
