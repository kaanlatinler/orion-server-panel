'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, ApiError, errorMessage } from '@/lib/api';
import type {
  AppLiveStatus,
  ApplicationItem,
  DeploymentDetail,
  DeploymentItem,
  JobStatus,
  PhpVersionInfo,
  RuntimeInfo,
  WebsiteCandidate,
  WebsiteItem,
} from '@/lib/types';

export function useWebsites() {
  return useQuery({ queryKey: ['websites'], queryFn: () => api<{ items: WebsiteItem[] }>('/websites').then((r) => r.items) });
}

export function useWebsite(id: string, opts: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: ['website', id],
    queryFn: () => api<WebsiteItem>(`/websites/${id}`),
    refetchInterval: opts.poll ? 3000 : false,
  });
}

export function useCandidates(enabled = true) {
  return useQuery({
    queryKey: ['website-candidates'],
    queryFn: () => api<{ items: WebsiteCandidate[] }>('/websites/candidates').then((r) => r.items),
    enabled,
  });
}

export function useRuntimes(enabled = true) {
  return useQuery({
    queryKey: ['runtimes'],
    queryFn: () => api<{ php: PhpVersionInfo[]; runtimes: RuntimeInfo[] }>('/runtimes'),
    enabled,
    staleTime: 30_000,
  });
}

const isActive = (d: DeploymentItem) => d.status === 'RUNNING' || d.status === 'QUEUED';

/** Dağıtım listesi; devam eden dağıtım varken kendiliğinden yenilenir. */
export function useDeployments(id: string) {
  return useQuery({
    queryKey: ['deployments', id],
    queryFn: () => api<{ items: DeploymentItem[] }>(`/websites/${id}/deployments`).then((r) => r.items),
    refetchInterval: (q) => (q.state.data?.some(isActive) ? 2000 : false),
  });
}

export function useDeployment(websiteId: string, depId: string | null, poll: boolean) {
  return useQuery({
    queryKey: ['deployment', websiteId, depId],
    queryFn: () => api<DeploymentDetail>(`/websites/${websiteId}/deployments/${depId}`),
    enabled: !!depId,
    refetchInterval: poll ? 1500 : false,
  });
}

export function useAppStatus(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ['app-status', id],
    queryFn: () => api<AppLiveStatus>(`/websites/${id}/app`),
    enabled,
    refetchInterval: 5000,
    retry: false,
  });
}

export function useAppLogs(id: string, lines: number, enabled: boolean, follow: boolean) {
  return useQuery({
    queryKey: ['app-logs', id, lines],
    queryFn: () => api<{ log: string }>(`/websites/${id}/app/logs?lines=${lines}`).then((r) => r.log),
    enabled,
    refetchInterval: follow ? 3000 : false,
    retry: false,
  });
}

export function useApplications() {
  return useQuery({
    queryKey: ['applications'],
    queryFn: () => api<{ items: ApplicationItem[] }>('/applications').then((r) => r.items),
    refetchInterval: 5000,
  });
}

export function useEnv(id: string) {
  return useQuery({ queryKey: ['website-env', id], queryFn: () => api<{ env: Record<string, string> }>(`/websites/${id}/env`).then((r) => r.env) });
}

const KEYS = new Set([
  'websites',
  'website',
  'website-candidates',
  'deployments',
  'deployment',
  'app-status',
  'app-logs',
  'applications',
  'website-env',
  'domains',
  'domain',
  'subdomains',
  'subdomain',
  'dashboard-summary',
]);

export function useInvalidateWebsites() {
  const qc = useQueryClient();
  return (skipId?: string) => {
    void qc.invalidateQueries({ predicate: (q) => KEYS.has(String(q.queryKey[0])) && !(skipId && q.queryKey.includes(skipId)) });
  };
}

export function useWebsiteAction<TVars = void, TRes = unknown>(
  fn: (v: TVars) => Promise<TRes>,
  success: string | ((r: TRes) => string) | null,
  opts: { deletes?: string } = {},
) {
  const invalidate = useInvalidateWebsites();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      if (success) toast.success(typeof success === 'function' ? success(r) : success);
      invalidate(opts.deletes);
    },
    onError: (err) => {
      toast.error(errorMessage(err), { duration: 12_000 });
      invalidate();
    },
  });
}

function readCookie(name: string): string {
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : '';
}

/**
 * Dosya yükleme (multipart). İlerleme bildirimi için XMLHttpRequest kullanılır;
 * CSRF başlıkları api() ile aynıdır.
 */
export function uploadFile(
  websiteId: string,
  file: File,
  query: { path?: string; extract: boolean; stripTop: boolean },
  onProgress: (pct: number) => void,
): Promise<{ files: number; bytes: number; extracted: boolean; dest: string }> {
  const qs = new URLSearchParams({ extract: query.extract ? '1' : '0', stripTop: query.stripTop ? '1' : '0' });
  if (query.path) qs.set('path', query.path);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/v1/websites/${websiteId}/upload?${qs.toString()}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('x-orion-client', 'web');
    xhr.setRequestHeader('x-csrf-token', readCookie('orion_csrf'));
    xhr.setRequestHeader('accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', 'Yükleme sırasında bağlantı koptu.'));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* boş */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as never);
      const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
      const msg = xhr.status === 413 ? 'Dosya çok büyük. Panel Nginx yapılandırmasındaki client_max_body_size sınırını aşıyor.' : e?.message ?? `Yükleme başarısız (HTTP ${xhr.status}).`;
      reject(new ApiError(xhr.status, e?.code ?? 'HTTP_ERROR', msg));
    };
    const fd = new FormData();
    fd.append('file', file);
    xhr.send(fd);
  });
}

/** Agent arka plan işini (ör. Node.js kurulumu) takip eder. */
export function useJob(jobId: string | null) {
  return useQuery({
    queryKey: ['job', jobId],
    queryFn: () => api<JobStatus>(`/runtimes/jobs/${jobId}?offset=0`),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data && q.state.data.state !== 'running' ? false : 1500),
  });
}
