'use client';
import { GitBranch, LayoutTemplate, Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { errorMessage } from '@/lib/api';
import { SiteStatusBadge } from '../hosting/badges';
import { formatDateTime } from '../hosting/format';
import { CreateWebsiteDialog } from './create-website-dialog';
import { ExternalSites } from '../hosting/external-sites';
import { AppStatusBadge, TYPE_INFO } from './labels';
import { useWebsites } from './queries';

export function WebsitesView({ initialCreate, preselect }: { initialCreate?: boolean; preselect?: string }) {
  const list = useWebsites();
  const [creating, setCreating] = useState(!!initialCreate);

  return (
    <PageContainer>
      <PageHeader
        title="Web Siteleri"
        description="Alan adlarınıza static, PHP, Node.js veya Python projesi yayınlayın. Dosya yükleyerek ya da Git deposundan."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus />
            Web sitesi yayınla
          </Button>
        }
      />
      {list.isError && <ErrorState message={errorMessage(list.error)} onRetry={() => void list.refetch()} />}
      {list.isPending && <Skeleton className="h-64 w-full" />}
      {/* Panelde kayıt yokken önce sunucuda bulunanlar gösterilir. */}
      {list.data?.length === 0 && <ExternalSites />}
      {list.data && list.data.length === 0 && (
        <Card>
          <EmptyState
            icon={LayoutTemplate}
            title="Panelden yayınlanan site yok"
            description="Bir alan adı veya alt alan adına proje bağlayın. Nginx, PHP-FPM ve systemd yapılandırması otomatik hazırlanır."
            action={
              <Button onClick={() => setCreating(true)}>
                <Plus />
                Web sitesi yayınla
              </Button>
            }
          />
        </Card>
      )}
      {list.data && list.data.length > 0 && (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <TR>
                <TH>Adres</TH>
                <TH>Tür</TH>
                <TH>Kaynak</TH>
                <TH>Uygulama</TH>
                <TH>Durum</TH>
                <TH>Son dağıtım</TH>
              </TR>
            </THead>
            <TBody>
              {list.data.map((w) => {
                const info = TYPE_INFO[w.type];
                return (
                  <TR key={w.id}>
                    <TD>
                      <Link href={`/websites/${w.id}`} className="font-medium hover:underline">
                        {w.displayName}
                      </Link>
                      <div className="font-mono text-[11px] text-muted-foreground">{w.appPath}</div>
                    </TD>
                    <TD>
                      <span className="inline-flex items-center gap-1.5 text-[13px]">
                        <info.icon className="size-3.5 text-muted-foreground" />
                        {info.short}
                        {w.phpVersion && <span className="text-muted-foreground">{w.phpVersion}</span>}
                        {w.laravel && <span className="text-muted-foreground">· Laravel</span>}
                      </span>
                    </TD>
                    <TD className="text-[13px] text-muted-foreground">
                      {w.git ? (
                        <span className="inline-flex items-center gap-1.5" title={w.git.url}>
                          <GitBranch className="size-3.5" />
                          {w.git.branch}
                          {w.git.lastCommit && <span className="font-mono text-xs">{w.git.lastCommit.slice(0, 7)}</span>}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5">
                          <Upload className="size-3.5" />
                          Yükleme
                        </span>
                      )}
                    </TD>
                    <TD>{w.application ? <AppStatusBadge status={w.application.status} /> : <span className="text-[13px] text-muted-foreground">—</span>}</TD>
                    <TD>
                      <SiteStatusBadge status={w.status} />
                    </TD>
                    <TD className="whitespace-nowrap text-[13px] text-muted-foreground">{formatDateTime(w.lastDeployAt)}</TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </Card>
      )}
      {list.data?.length !== 0 && <ExternalSites />}
      <CreateWebsiteDialog open={creating} onOpenChange={setCreating} preselect={preselect} />
    </PageContainer>
  );
}
