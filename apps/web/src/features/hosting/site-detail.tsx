'use client';
import { AppWindow, ArrowLeft, ExternalLink, MoreHorizontal, Power, PowerOff, RotateCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageContainer, PageHeader } from '@/components/page-header';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/switch';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage } from '@/lib/api';
import type { SiteBase, SiteKind } from '@/lib/types';
import { SiteStatusBadge } from './badges';
import { DnsCard, Notice } from './dns-card';
import { formatDate } from './format';
import { sitePath, useSiteAction } from './queries';
import { SiteSettingsCard } from './site-settings-card';
import { SslCard } from './ssl-card';

/** Alan adı ve alt alan adı detay sayfalarının ortak iskeleti. */
export function SiteDetail({
  kind,
  query,
  back,
  extra,
  deleteBlockedReason,
}: {
  kind: SiteKind;
  query: { data?: SiteBase; isError: boolean; error: unknown; refetch: () => unknown };
  back: { href: string; label: string };
  extra?: React.ReactNode;
  deleteBlockedReason?: string;
}) {
  const site = query.data;
  if (query.isError) {
    return (
      <PageContainer>
        <BackLink {...back} />
        <ErrorState message={errorMessage(query.error)} onRetry={() => void query.refetch()} />
      </PageContainer>
    );
  }
  if (!site) {
    return (
      <PageContainer className="space-y-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </PageContainer>
    );
  }
  return <Loaded kind={kind} site={site} back={back} extra={extra} deleteBlockedReason={deleteBlockedReason} />;
}

function Loaded({
  kind,
  site,
  back,
  extra,
  deleteBlockedReason,
}: {
  kind: SiteKind;
  site: SiteBase;
  back: { href: string; label: string };
  extra?: React.ReactNode;
  deleteBlockedReason?: string;
}) {
  const router = useRouter();
  const path = sitePath(kind, site.id);
  const [disableOpen, setDisableOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [archive, setArchive] = useState(true);
  const enable = useSiteAction(() => api(`${path}/enable`, { method: 'POST' }), 'Site yeniden yayında.');
  const disable = useSiteAction(() => api(`${path}/disable`, { method: 'POST' }), 'Site devre dışı bırakıldı. Ziyaretçiler 503 sayfası görecek.');
  const reapply = useSiteAction(() => api(`${path}/reapply`, { method: 'POST' }), 'Nginx yapılandırması yeniden oluşturuldu.');
  const remove = useSiteAction(
    () => api(path, { method: 'DELETE', body: { archiveFiles: archive } }),
    archive ? 'Site silindi. Dosyalar /var/backups/orion/deleted altına arşivlendi.' : 'Site ve dosyaları silindi.',
    { deletes: site.id },
  );
  const scheme = site.certificate && site.sslStatus !== 'FAILED' && site.sslStatus !== 'NONE' ? 'https' : 'http';

  return (
    <PageContainer className="space-y-4">
      <BackLink {...back} />
      <PageHeader
        className="pb-1"
        title={site.displayName}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <SiteStatusBadge status={site.status} />
            <span>{site.technology}</span>
            <span aria-hidden>·</span>
            <span>Eklenme: {formatDate(site.createdAt)}</span>
          </span>
        }
        actions={
          <>
            <Button variant="secondary" size="sm" asChild>
              <a href={`${scheme}://${site.hostname}`} target="_blank" rel="noopener noreferrer">
                <ExternalLink />
                Siteyi aç
              </a>
            </Button>
            {site.status === 'DISABLED' ? (
              <Button size="sm" onClick={() => enable.mutate()} loading={enable.isPending}>
                <Power />
                Aktif et
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" size="icon" aria-label="Diğer işlemler">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {site.status !== 'DISABLED' && (
                  <DropdownMenuItem onSelect={() => setDisableOpen(true)}>
                    <PowerOff />
                    Devre dışı bırak
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => reapply.mutate()} disabled={reapply.isPending}>
                  <RotateCw />
                  Yapılandırmayı yeniden uygula
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setDeleteOpen(true)}>
                  <Trash2 />
                  Sil
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      {site.lastError && site.status === 'ERROR' && (
        <Notice tone="danger">
          <span className="font-medium text-foreground">Yapılandırma uygulanamadı: </span>
          {site.lastError} Sorunu giderdikten sonra “Yapılandırmayı yeniden uygula” işlemini kullanın.
        </Notice>
      )}
      <WebsiteLinkCard kind={kind} site={site} />
      <SiteSettingsCard kind={kind} site={site} />
      <DnsCard kind={kind} id={site.id} />
      <SslCard kind={kind} site={site} />
      {extra}

      <ConfirmDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        title="Site devre dışı bırakılsın mı?"
        description="Nginx yapılandırması korunur ancak ziyaretçilere 503 (bakımda) yanıtı döner. Dosyalar silinmez; istediğiniz zaman yeniden aktif edebilirsiniz."
        confirmLabel="Devre dışı bırak"
        loading={disable.isPending}
        onConfirm={() => disable.mutate(undefined, { onSuccess: () => setDisableOpen(false) })}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`${site.displayName} silinsin mi?`}
        description={
          deleteBlockedReason ?? 'Nginx yapılandırması ve varsa SSL sertifikası kaldırılır. Bu işlem için parolanız istenebilir.'
        }
        confirmLabel="Kalıcı olarak sil"
        confirmText={deleteBlockedReason ? undefined : site.hostname}
        loading={remove.isPending}
        onConfirm={() => {
          if (deleteBlockedReason) return setDeleteOpen(false);
          remove.mutate(undefined, { onSuccess: () => router.push(back.href) });
        }}
      >
        {!deleteBlockedReason && (
          <label className="flex items-start gap-2 text-[13px]">
            <Checkbox checked={archive} onChange={(e) => setArchive(e.target.checked)} className="mt-0.5" />
            <span>
              Site dosyalarını arşivle
              <span className="block text-xs text-muted-foreground">
                Dosyalar silinmek yerine <span className="font-mono">/var/backups/orion/deleted</span> altına taşınır. İşaretlenmezse dosyalar kalıcı olarak silinir.
              </span>
            </span>
          </label>
        )}
      </ConfirmDialog>
    </PageContainer>
  );
}

function WebsiteLinkCard({ kind, site }: { kind: SiteKind; site: SiteBase }) {
  const w = site.website;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-surface px-4 py-3">
      <div className="flex items-center gap-2.5 text-[13px]">
        <AppWindow className="size-4 text-muted-foreground" />
        {w ? (
          <span>
            Bu adreste bir <span className="font-medium">{site.technology}</span> web sitesi yayında
            {w.source === 'GIT' ? ' (Git ile dağıtılıyor)' : ''}.
          </span>
        ) : (
          <span className="text-muted-foreground">Bu adres şu an varsayılan static sayfayı yayınlıyor. PHP, Node.js veya Python projesi bağlayabilirsiniz.</span>
        )}
      </div>
      <Button size="sm" variant={w ? 'secondary' : 'default'} asChild>
        <Link href={w ? `/websites/${w.id}` : `/websites?create=1&site=${kind}:${site.id}`}>{w ? 'Web sitesini yönet' : 'Web sitesi yayınla'}</Link>
      </Button>
    </div>
  );
}

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground">
      <ArrowLeft className="size-3.5" />
      {label}
    </Link>
  );
}
