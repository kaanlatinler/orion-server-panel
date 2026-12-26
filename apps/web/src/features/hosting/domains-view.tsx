'use client';
import { Globe, Plus, Search } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { errorMessage } from '@/lib/api';
import { AddDomainDialog } from './add-site-dialogs';
import { ExternalSites } from './external-sites';
import { SiteStatusBadge, SslBadge } from './badges';
import { formatDate } from './format';
import { useAddresses, useDomains } from './queries';
import { SiteRowMenu } from './site-row-menu';

export function DomainsView({ initialAdd = false }: { initialAdd?: boolean }) {
  const domains = useDomains();
  const addr = useAddresses();
  const [adding, setAdding] = useState(initialAdd);
  const [q, setQ] = useState('');
  const items = useMemo(() => (domains.data ?? []).filter((d) => d.displayName.includes(q.trim().toLowerCase()) || d.hostname.includes(q.trim().toLowerCase())), [domains.data, q]);
  const ip = addr.data?.ipv4 ?? addr.data?.ipv6 ?? '—';

  return (
    <PageContainer>
      <PageHeader
        title="Alan Adları"
        description="Alan adı eklediğinizde site dizini ve Nginx yapılandırması otomatik oluşturulur."
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus />
            Alan adı ekle
          </Button>
        }
      />
      {domains.isError && <ErrorState message={errorMessage(domains.error)} onRetry={() => void domains.refetch()} />}
      {domains.isPending && <Skeleton className="h-64 w-full" />}
      {/* Panelde kayıt yokken önce sunucuda bulunanlar gösterilir. */}
      {domains.data?.length === 0 && <ExternalSites only="domains" title="Sunucuda bulunan alan adları" />}
      {domains.data && domains.data.length === 0 && (
        <Card>
          <EmptyState
            icon={Globe}
            title="Panelden eklenen alan adı yok"
            description="İlk alan adınızı ekleyin. Ardından DNS sağlayıcınızda A kaydını bu sunucuya yönlendirip SSL oluşturabilirsiniz."
            action={
              <Button onClick={() => setAdding(true)}>
                <Plus />
                Alan adı ekle
              </Button>
            }
          />
        </Card>
      )}
      {domains.data && domains.data.length > 0 && (
        <Card className="overflow-hidden">
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <Search className="size-4 text-muted-foreground" />
            <Input className="h-7 border-0 px-0 shadow-none focus-visible:ring-0" placeholder="Alan adı ara" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Alan adı ara" />
            <span className="shrink-0 text-xs text-muted-foreground">{items.length} kayıt</span>
          </div>
          <Table>
            <THead>
              <TR>
                <TH>Alan adı</TH>
                <TH>Site dizini</TH>
                <TH>IP adresi</TH>
                <TH>SSL</TH>
                <TH>Durum</TH>
                <TH>Teknoloji</TH>
                <TH>Eklenme</TH>
                <TH className="w-10" />
              </TR>
            </THead>
            <TBody>
              {items.map((d) => (
                <TR key={d.id}>
                  <TD>
                    <Link href={`/domains/${d.id}`} className="font-medium hover:underline">
                      {d.displayName}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      {d.withWww ? `www.${d.displayName} dahil` : 'yalnızca kök alan adı'}
                      {d.subdomainCount > 0 && ` · ${d.subdomainCount} alt alan adı`}
                    </div>
                  </TD>
                  <TD className="max-w-64 truncate font-mono text-xs text-muted-foreground" title={d.documentRoot}>
                    {d.documentRoot}
                  </TD>
                  <TD className="font-mono text-xs">{ip}</TD>
                  <TD>
                    <SslBadge status={d.sslStatus} staging={d.certificate?.staging} />
                  </TD>
                  <TD>
                    <SiteStatusBadge status={d.status} />
                  </TD>
                  <TD className="text-[13px] text-muted-foreground">{d.technology}</TD>
                  <TD className="whitespace-nowrap text-[13px] text-muted-foreground">{formatDate(d.createdAt)}</TD>
                  <TD>
                    <SiteRowMenu kind="domain" site={d} />
                  </TD>
                </TR>
              ))}
              {items.length === 0 && (
                <TR>
                  <TD colSpan={8} className="py-8 text-center text-[13px] text-muted-foreground">
                    “{q}” ile eşleşen alan adı yok.
                  </TD>
                </TR>
              )}
            </TBody>
          </Table>
        </Card>
      )}
      {domains.data?.length !== 0 && <ExternalSites only="domains" title="Sunucuda bulunan alan adları" />}
      <AddDomainDialog open={adding} onOpenChange={setAdding} />
    </PageContainer>
  );
}
