'use client';
import { ExternalLink, Rocket } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { PageContainer, PageHeader } from '@/components/page-header';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, errorMessage } from '@/lib/api';
import type { DeploymentDetail, WebsiteItem } from '@/lib/types';
import { SiteStatusBadge } from '../hosting/badges';
import { Notice } from '../hosting/dns-card';
import { formatDateTime } from '../hosting/format';
import { BackLink } from '../hosting/site-detail';
import { AppTab } from './app-tab';
import { DeployTab } from './deploy-tab';
import { EnvTab } from './env-tab';
import { TYPE_INFO } from './labels';
import { useDeployments, useInvalidateWebsites, useWebsite, useWebsiteAction } from './queries';
import { SettingsTab } from './settings-tab';
import { UploadTab } from './upload-tab';

const TABS = ['overview', 'files', 'deploy', 'env', 'app'] as const;
type Tab = (typeof TABS)[number];

export function WebsiteDetailView({ id }: { id: string }) {
  const q = useWebsite(id);
  if (q.isError) {
    return (
      <PageContainer>
        <BackLink href="/websites" label="Web siteleri" />
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      </PageContainer>
    );
  }
  if (!q.data) {
    return (
      <PageContainer className="space-y-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-64 w-full" />
      </PageContainer>
    );
  }
  return <Loaded w={q.data} />;
}

function Loaded({ w }: { w: WebsiteItem }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const isApp = !!w.application;
  const requested = params.get('tab') as Tab | null;
  const tab: Tab = requested && TABS.includes(requested) && (requested !== 'app' || isApp) ? requested : 'overview';
  const setTab = (t: string) => router.replace(`${pathname}?tab=${t}`, { scroll: false });

  const deployments = useDeployments(w.id);
  const running = deployments.data?.some((d) => d.status === 'RUNNING' || d.status === 'QUEUED') ?? false;
  // Dağıtım bittiğinde site, uygulama ve liste verilerini tazele.
  const invalidate = useInvalidateWebsites();
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) invalidate();
    wasRunning.current = running;
  }, [running, invalidate]);
  const deploy = useWebsiteAction(() => api<DeploymentDetail>(`/websites/${w.id}/deploy`, { method: 'POST' }), 'Dağıtım başladı.');
  const info = TYPE_INFO[w.type];
  const scheme = w.site.https ? 'https' : 'http';
  const siteHref = `${w.site.kind === 'domain' ? '/domains' : '/subdomains'}/${w.site.id}`;

  return (
    <PageContainer className="space-y-4">
      <BackLink href="/websites" label="Web siteleri" />
      <PageHeader
        className="pb-1"
        title={w.displayName}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <SiteStatusBadge status={w.status} />
            <span className="inline-flex items-center gap-1">
              <info.icon className="size-3.5" />
              {info.label}
              {w.phpVersion && ` · PHP ${w.phpVersion}`}
              {w.laravel && ' · Laravel'}
            </span>
            <span aria-hidden>·</span>
            <span>Son dağıtım: {formatDateTime(w.lastDeployAt)}</span>
            <span aria-hidden>·</span>
            <Link href={siteHref} className="hover:text-foreground hover:underline">
              Alan adı ayarları ve SSL
            </Link>
          </span>
        }
        actions={
          <>
            <Button variant="secondary" size="sm" asChild>
              <a href={`${scheme}://${w.hostname}`} target="_blank" rel="noopener noreferrer">
                <ExternalLink />
                Siteyi aç
              </a>
            </Button>
            <Button
              size="sm"
              loading={deploy.isPending}
              disabled={running}
              onClick={() => deploy.mutate(undefined, { onSuccess: () => setTab('deploy') })}
              title={w.git ? 'Depodan çek, bağımlılıkları kur, derle ve yeniden başlat' : 'Bağımlılıkları kur, derle ve yeniden başlat'}
            >
              <Rocket />
              {running ? 'Dağıtılıyor…' : 'Dağıt'}
            </Button>
          </>
        }
      />
      {w.lastError && (
        <Notice tone="danger">
          <span className="font-medium text-foreground">Son işlem başarısız: </span>
          {w.lastError}
        </Notice>
      )}
      {isApp && w.application && !w.application.configured && !running && (
        <Notice tone="info">
          Uygulama henüz çalıştırılmadı. Dosyaları yükleyin veya depoyu bağlayın, ardından <span className="font-medium text-foreground">Dağıt</span>{' '}
          ile bağımlılıkları kurup uygulamayı başlatın.
        </Notice>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overview">Genel</TabsTrigger>
          <TabsTrigger value="files">Dosya yükleme</TabsTrigger>
          <TabsTrigger value="deploy">
            Dağıtım{running && <span className="ml-1.5 inline-block size-1.5 animate-pulse rounded-full bg-primary align-middle" />}
          </TabsTrigger>
          <TabsTrigger value="env">Ortam değişkenleri</TabsTrigger>
          {isApp && <TabsTrigger value="app">Uygulama</TabsTrigger>}
        </TabsList>
        <TabsContent value="overview">
          <SettingsTab w={w} />
        </TabsContent>
        <TabsContent value="files">
          <UploadTab w={w} />
        </TabsContent>
        <TabsContent value="deploy">
          <DeployTab w={w} />
        </TabsContent>
        <TabsContent value="env">
          <EnvTab w={w} />
        </TabsContent>
        {isApp && (
          <TabsContent value="app">
            <AppTab w={w} />
          </TabsContent>
        )}
      </Tabs>
    </PageContainer>
  );
}
