'use client';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Select } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, errorMessage } from '@/lib/api';
import type { ServiceStatus } from '@/lib/types';
import { AuditLogView } from '../settings/audit-log-view';
import { LogViewer } from './log-viewer';

type SiteFile = 'access' | 'error' | 'php' | 'app';
interface LogSite {
  kind: 'domain' | 'subdomain';
  id: string;
  hostname: string;
  displayName: string;
  files: SiteFile[];
}

export const siteFileLabels: Record<SiteFile, string> = {
  access: 'Nginx erişim logu',
  error: 'Nginx hata logu',
  php: 'PHP hata logu',
  app: 'Uygulama günlüğü',
};

function useParamState() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const set = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  };
  return { params, set };
}

function SiteLogs() {
  const { params, set } = useParamState();
  const q = useQuery({ queryKey: ['log-sources'], queryFn: () => api<{ sites: LogSite[] }>('/logs/sources') });
  if (q.isError) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 w-full" />;
  const sites = q.data.sites;
  if (!sites.length) return <EmptyState icon={FileText} title="Henüz site yok" description="Bir alan adı eklediğinizde Nginx ve uygulama logları burada görünür." />;
  const key = params.get('site');
  const site = sites.find((s) => `${s.kind}:${s.id}` === key) ?? sites[0]!;
  const fileParam = params.get('file') as SiteFile | null;
  const file = fileParam && site.files.includes(fileParam) ? fileParam : site.files[0]!;
  return (
    <Card>
      <CardContent className="space-y-3 pt-5">
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Site" className="w-72" value={`${site.kind}:${site.id}`} onChange={(e) => set({ site: e.target.value, file: null })}>
            {sites.map((s) => (
              <option key={`${s.kind}:${s.id}`} value={`${s.kind}:${s.id}`}>
                {s.displayName}
              </option>
            ))}
          </Select>
          <div className="flex rounded-md border p-0.5">
            {site.files.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => set({ site: `${site.kind}:${site.id}`, file: f })}
                className={`rounded px-2.5 py-1 text-xs transition-colors ${f === file ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {siteFileLabels[f]}
              </button>
            ))}
          </div>
        </div>
        <LogViewer key={`${site.id}:${file}`} url={`/logs/site/${site.kind}/${site.id}/${file}`} />
      </CardContent>
    </Card>
  );
}

function ServiceLogs() {
  const { params, set } = useParamState();
  const q = useQuery({ queryKey: ['services'], queryFn: () => api<ServiceStatus[]>('/system/services') });
  if (q.isError) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 w-full" />;
  const services = q.data.filter((s) => s.installed);
  if (!services.length) return <EmptyState icon={FileText} title="Kurulu servis bulunamadı" description="Agent'ın izlediği servislerden hiçbiri bu sunucuda kurulu değil." />;
  const name = services.find((s) => s.name === params.get('service'))?.name ?? services[0]!.name;
  return (
    <Card>
      <CardContent className="space-y-3 pt-5">
        <Select aria-label="Servis" className="w-72" value={name} onChange={(e) => set({ service: e.target.value })}>
          {services.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name}
              {s.description ? ` · ${s.description}` : ''}
            </option>
          ))}
        </Select>
        <LogViewer key={name} url={`/system/services/${encodeURIComponent(name)}/logs`} />
      </CardContent>
    </Card>
  );
}

export function LogsView() {
  const { params, set } = useParamState();
  const tab = params.get('tab') ?? 'sites';
  return (
    <PageContainer>
      <PageHeader title="Loglar" description="Site, uygulama ve servis logları ile panelde yapılan işlemlerin kaydı. Yalnızca panelin yönettiği siteler ve izin verilen servisler gösterilir." />
      <Tabs value={tab} onValueChange={(v) => set({ tab: v })}>
        <TabsList>
          <TabsTrigger value="sites">Site logları</TabsTrigger>
          <TabsTrigger value="services">Servis logları</TabsTrigger>
          <TabsTrigger value="audit">İşlem kayıtları</TabsTrigger>
        </TabsList>
        <TabsContent value="sites">
          <SiteLogs />
        </TabsContent>
        <TabsContent value="services">
          <ServiceLogs />
        </TabsContent>
        <TabsContent value="audit">
          <AuditLogView embedded />
        </TabsContent>
      </Tabs>
    </PageContainer>
  );
}
