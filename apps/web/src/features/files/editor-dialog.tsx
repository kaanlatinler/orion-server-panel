'use client';
import { Download, FileWarning, Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage } from '@/lib/api';
import { formatBytes } from '../websites/labels';
import { CodeArea } from './code-area';
import { downloadUrl, filesBase, type FileSite, useFile, useFsAction } from './queries';

/** Metin dosyaları için dahili düzenleyici. Ctrl/Cmd+S kaydeder, Tab girinti ekler. */
export function EditorDialog({ site, path, onClose }: { site: FileSite; path: string | null; onClose: () => void }) {
  const q = useFile(site, path);
  const [text, setText] = useState('');
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    if (q.data && loadedFor !== q.data.path + q.data.modTime) {
      setText(q.data.content);
      setLoadedFor(q.data.path + q.data.modTime);
    }
  }, [q.data, loadedFor]);
  useEffect(() => {
    if (!path) setLoadedFor(null);
  }, [path]);

  const original = q.data?.content ?? '';
  const dirty = !!q.data && !q.data.binary && !q.data.tooBig && text !== original;
  const save = useFsAction(
    (content: string) => api(`${filesBase(site)}/write`, { method: 'PUT', body: { path, content } }),
    'Dosya kaydedildi.',
  );
  const doSave = () => {
    if (!dirty || save.isPending) return;
    const content = text;
    save.mutate(content, { onSuccess: () => void q.refetch() });
  };
  const close = () => (dirty ? setConfirmClose(true) : onClose());

  const f = q.data;
  return (
    <Dialog open={!!path} onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex h-[88vh] max-w-6xl flex-col overflow-hidden" onEscapeKeyDown={(e) => dirty && (e.preventDefault(), setConfirmClose(true))}>
        <div className="flex items-center gap-3 border-b px-4 py-3 pr-12">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate font-mono text-[13px]">
              {path}
              {dirty && <span className="ml-2 text-warning">● değiştirildi</span>}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {f ? `${formatBytes(f.size)} · ${f.mode}` : 'Yükleniyor…'} · Ctrl+S ile kaydet
            </DialogDescription>
          </div>
          <Button size="sm" onClick={doSave} disabled={!dirty} loading={save.isPending}>
            <Save />
            Kaydet
          </Button>
        </div>
        <div className="min-h-0 flex-1">
          {q.isError ? (
            <p className="p-4 text-[13px] text-danger">{errorMessage(q.error)}</p>
          ) : !f ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ) : f.binary || f.tooBig ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <FileWarning className="size-8 text-muted-foreground" />
              <p className="max-w-md text-[13px] text-muted-foreground">
                {f.tooBig ? `Bu dosya düzenleyicide açılamayacak kadar büyük (${formatBytes(f.size)}, en fazla 2 MB).` : 'Bu dosya metin değil (ikili dosya); düzenleyicide açılamaz.'}
              </p>
              <Button variant="secondary" size="sm" asChild>
                <a href={downloadUrl(site, f.path)}>
                  <Download />
                  İndir
                </a>
              </Button>
            </div>
          ) : (
            <CodeArea value={text} onChange={setText} onSave={doSave} />
          )}
        </div>
      </DialogContent>
      <ConfirmDialog
        open={confirmClose}
        onOpenChange={setConfirmClose}
        title="Kaydedilmemiş değişiklikler var"
        description="Düzenleyiciyi kapatırsanız değişiklikler kaybolur."
        confirmLabel="Kaydetmeden kapat"
        onConfirm={() => {
          setConfirmClose(false);
          setText(original);
          onClose();
        }}
      />
    </Dialog>
  );
}
