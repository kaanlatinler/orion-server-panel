'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import type { DnsRecord, DomainDetail, DomainItem, PrecheckResult, ServerAddresses, SiteKind, SslListItem, SslSettings, SubdomainItem } from '@/lib/types';

export const sitePath = (kind: SiteKind, id: string) => `${kind === 'domain' ? '/domains' : '/subdomains'}/${id}`;
export const siteHref = (kind: SiteKind, id: string) => sitePath(kind, id);

export function useDomains() {
  return useQuery({ queryKey: ['domains'], queryFn: () => api<{ items: DomainItem[] }>('/domains').then((r) => r.items) });
}

export function useDomain(id: string) {
  return useQuery({ queryKey: ['domain', id], queryFn: () => api<DomainDetail>(`/domains/${id}`) });
}

export function useSubdomains() {
  return useQuery({ queryKey: ['subdomains'], queryFn: () => api<{ items: SubdomainItem[] }>('/subdomains').then((r) => r.items) });
}

export function useSubdomain(id: string) {
  return useQuery({ queryKey: ['subdomain', id], queryFn: () => api<SubdomainItem>(`/subdomains/${id}`) });
}

export function useAddresses() {
  return useQuery({ queryKey: ['hosting-addresses'], queryFn: () => api<ServerAddresses>('/hosting/addresses'), staleTime: 5 * 60_000 });
}

export function useDnsRecords(kind: SiteKind, id: string) {
  return useQuery({
    queryKey: ['dns', kind, id],
    queryFn: () => api<{ addresses: ServerAddresses; records: DnsRecord[] }>(`${sitePath(kind, id)}/dns`),
  });
}

export function useSslList() {
  return useQuery({ queryKey: ['ssl'], queryFn: () => api<{ items: SslListItem[]; settings: SslSettings }>('/ssl') });
}

const HOSTING_KEYS = new Set(['domains', 'domain', 'subdomains', 'subdomain', 'ssl', 'dns', 'dashboard-summary']);

/**
 * Site üzerinde değişiklik yapan işlemler sonrası ilgili tüm sorguları yeniler.
 * `skipId` verilirse (silinen kayıt) o kayda ait sorgular yeniden çekilmez (404 almamak için).
 */
export function useInvalidateHosting() {
  const qc = useQueryClient();
  return (skipId?: string) => {
    void qc.invalidateQueries({ predicate: (q) => HOSTING_KEYS.has(String(q.queryKey[0])) && !(skipId && q.queryKey.includes(skipId)) });
  };
}

export function useSiteAction<TVars = void, TRes = unknown>(
  fn: (v: TVars) => Promise<TRes>,
  success: string | ((r: TRes) => string),
  opts: { deletes?: string } = {},
) {
  const invalidate = useInvalidateHosting();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      toast.success(typeof success === 'function' ? success(r) : success);
      invalidate(opts.deletes);
    },
    onError: (err) => {
      toast.error(errorMessage(err), { duration: 10_000 });
      invalidate();
    },
  });
}

export function useDnsCheck(kind: SiteKind, id: string) {
  return useMutation({ mutationFn: () => api<{ results: PrecheckResult[] }>(`${sitePath(kind, id)}/dns/check`, { method: 'POST' }).then((r) => r.results) });
}
