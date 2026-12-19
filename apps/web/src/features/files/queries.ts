'use client';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import type { SiteKind } from '@/lib/types';

export interface FileSite {
  kind: SiteKind;
  id: string;
  hostname: string;
  displayName: string;
  rootPath: string;
  documentRoot: string;
}

export interface FsEntry {
  name: string;
  type: 'file' | 'dir' | 'symlink' | 'other';
  size: number;
  mode: string;
  octal: string;
  owner: string;
  group: string;
  modTime: string;
  target?: string;
}

export interface FsList {
  path: string;
  entries: FsEntry[];
  truncated: boolean;
  writable: boolean;
}

export interface FsFile {
  path: string;
  size: number;
  binary: boolean;
  tooBig: boolean;
  content: string;
  mode: string;
  modTime: string;
}

export const filesBase = (s: Pick<FileSite, 'kind' | 'id'>) => `/files/${s.kind}/${s.id}`;
export const downloadUrl = (s: Pick<FileSite, 'kind' | 'id'>, path: string) => `/api/v1${filesBase(s)}/download?path=${encodeURIComponent(path)}`;

export function useFileSites() {
  return useQuery({ queryKey: ['file-sites'], queryFn: () => api<{ items: FileSite[] }>('/files/sites').then((r) => r.items) });
}

export function useDir(site: FileSite | undefined, path: string) {
  return useQuery({
    queryKey: ['fs-list', site?.kind, site?.id, path],
    queryFn: () => api<FsList>(`${filesBase(site!)}/list?path=${encodeURIComponent(path)}`),
    enabled: !!site,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useFile(site: FileSite, path: string | null) {
  return useQuery({
    queryKey: ['fs-read', site.kind, site.id, path],
    queryFn: () => api<FsFile>(`${filesBase(site)}/read?path=${encodeURIComponent(path!)}`),
    enabled: !!path,
    gcTime: 0,
    retry: false,
  });
}

/** Dosya işlemi: başarıda bildirim gösterir ve dizin listesini yeniler. */
export function useFsAction<TVars, TRes = unknown>(fn: (v: TVars) => Promise<TRes>, success: string | ((r: TRes, v: TVars) => string) | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, v) => {
      if (success) toast.success(typeof success === 'function' ? success(r, v) : success);
      void qc.invalidateQueries({ queryKey: ['fs-list'] });
    },
    onError: (err) => {
      toast.error(errorMessage(err), { duration: 10_000 });
      void qc.invalidateQueries({ queryKey: ['fs-list'] });
    },
  });
}
