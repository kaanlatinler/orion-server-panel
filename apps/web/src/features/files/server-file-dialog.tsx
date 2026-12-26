'use client';
import { useQuery } from '@tanstack/react-query';
import { Download, FileWarning, Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage } from '@/lib/api';
import type { RootFile, RootResult } from '@/lib/types';
import { formatBytes } from '@/lib/utils';
import { CodeArea } from './code-area';

/** Büyük dosyalarda bir seferde okunan parça. */
const CHUNK = 256 * 1024;

/** Sunucudaki herhangi bir metin dosyasını düzenler; büyük dosyaları parça parça gösterir. */
export function ServerFileDialog({ path, onClose, onDownload }: { path: string; onClose: () => void; onDownload: () => void }) {
  // null: dosyanın tamamı istenir; büyükse agent ilk parçayı döner ve parçalı görünüme geçilir.
  const [offset, setOffset] = useState<number | null>(null);
  const [text, setText] = useState('');
  const [discard, setDiscard] = useState(false);
  const qs = new URLSearchParams({ path, ...(offset === null ? {} : { offset: String(offset), limit: String(CHUNK) }) }).toString();
  const q = useQuery({ queryKey: ['server-file', qs], queryFn: () => api<RootFile>(`/fs/read?${qs}`), gcTime: 0, retry: false, refetchOnWindowFocus: false });
  const f = q.data;
  const partial = !!f && !f.binary && (f.offset > 0 || f.length < f.size);
  useEffect(() => {
    if (f) setText(f.content);
  }, [f]);
  const dirty = !!f?.editable && text !== f.content;
  const save = useAction((content: string) => api<RootResult>('/fs/write', { method: 'POST', body: { path, content, sha256: f!.sha256 ?? '' } }), 'Dosya kaydedildi. Önceki hâli yedeklendi.', ['server-fs', 'server-file', 'nginx-files', 'config-snapshots']);
  const doSave = () => dirty && !save.isPending && save.mutate(text);
  const close = () => (dirty ? setDiscard(true) : onClose());
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex h-[88vh] max-w-6xl flex-col overflow-hidden">
        <div className="flex items-center gap-2 border-b px-4 py-3 pr-12">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate font-mono text-[13px]">
              {path}
              {dirty && <span className="ml-2 text-warning">● değiştirildi</span>}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {f ? `${formatBytes(f.size)} · ${f.mode} · ${f.owner}:${f.group}` : 'Yükleniyor…'}
              {f?.realPath && f.realPath !== path && ` · ${f.realPath}`}
              {f && !f.editable && f.reason && ` · Salt okunur: ${f.reason}`}
            </DialogDescription>
          </div>
          <Button variant="secondary" size="sm" onClick={onDownload}>
            <Download />
            İndir
          </Button>
          {f?.editable && (
            <Button size="sm" onClick={doSave} disabled={!dirty} loading={save.isPending}>
              <Save />
              Kaydet
            </Button>
          )}
        </div>
        {partial && (
          <div className="flex flex-wrap items-center gap-2 border-b bg-surface-2 px-4 py-1.5 text-xs text-muted-foreground">
            <span className="flex-1">
              {formatBytes(f.offset)} – {formatBytes(f.offset + f.length)} arası gösteriliyor
            </span>
            <Button variant="ghost" size="sm" disabled={f.offset === 0} onClick={() => setOffset(0)}>
              Başa git
            </Button>
            <Button variant="ghost" size="sm" disabled={f.offset === 0} onClick={() => setOffset(Math.max(0, f.offset - CHUNK))}>
              Önceki
            </Button>
            <Button variant="ghost" size="sm" disabled={f.offset + f.length >= f.size} onClick={() => setOffset(f.offset + f.length)}>
              Sonraki
            </Button>
            <Button variant="ghost" size="sm" disabled={f.offset + f.length >= f.size} onClick={() => setOffset(Math.max(0, f.size - CHUNK))}>
              Sona git
            </Button>
          </div>
        )}
        <div className="min-h-0 flex-1">
          {q.isError ? (
            <p className="p-4 text-[13px] text-danger">{errorMessage(q.error)}</p>
          ) : !f ? (
            <Skeleton className="m-4 h-40" />
          ) : f.binary ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <FileWarning className="size-8 text-muted-foreground" />
              <p className="text-[13px] text-muted-foreground">Bu dosya metin değil; görüntülemek için indirin.</p>
            </div>
          ) : (
            <CodeArea value={text} onChange={setText} onSave={doSave} readOnly={!f.editable} />
          )}
        </div>
      </DialogContent>
      <ConfirmDialog open={discard} onOpenChange={setDiscard} title="Kaydedilmemiş değişiklikler var" description="Kapatırsanız değişiklikler kaybolur." confirmLabel="Kaydetmeden kapat" onConfirm={onClose} />
    </Dialog>
  );
}
