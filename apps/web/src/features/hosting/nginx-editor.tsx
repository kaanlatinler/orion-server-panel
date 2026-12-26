'use client';
import { useQuery } from '@tanstack/react-query';
import { Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage } from '@/lib/api';
import type { ConfigChange, NginxContent } from '@/lib/types';
import { CodeArea } from '../files/code-area';

export const OWNER_LABEL: Record<NginxContent['owner'], string> = { external: 'Panel dışı', orion: 'Panelin ürettiği site', panel: 'Panelin kendisi' };

/** Nginx dosyası düzenleyici. Kaydetmeden önce sunucuda yedek alınır ve "nginx -t" çalışır. */
export function NginxEditor({ path, onClose }: { path: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ['nginx-file', path], queryFn: () => api<NginxContent>(`/server-config/nginx/file?path=${encodeURIComponent(path)}`), gcTime: 0, retry: false, refetchOnWindowFocus: false });
  const [text, setText] = useState('');
  const [discard, setDiscard] = useState(false);
  const f = q.data;
  useEffect(() => {
    if (f) setText(f.content);
  }, [f?.sha256]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = !!f && f.editable && text !== f.content;
  const save = useAction((content: string) => api<ConfigChange>('/server-config/nginx/file', { method: 'PUT', body: { path, content, sha256: f!.sha256 } }), 'Kaydedildi, Nginx testi geçti ve yeniden yüklendi.', ['external-sites', 'nginx-files', 'config-snapshots', 'nginx-file']);
  const doSave = () => dirty && !save.isPending && save.mutate(text);
  const close = () => (dirty ? setDiscard(true) : onClose());
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="flex h-[88vh] max-w-5xl flex-col overflow-hidden">
        <div className="flex items-center gap-3 border-b px-4 py-3 pr-12">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate font-mono text-[13px]">
              {path}
              {dirty && <span className="ml-2 text-warning">● değiştirildi</span>}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {f && !f.editable ? 'Bu dosyayı panel yönetir; buradan değiştirilemez.' : 'Kaydederken dosya yedeklenir ve Nginx testi yapılır. Test başarısız olursa hiçbir şey değişmez.'}
            </DialogDescription>
          </div>
          {f && <Badge>{OWNER_LABEL[f.owner]}</Badge>}
          {f?.editable && (
            <Button size="sm" onClick={doSave} disabled={!dirty} loading={save.isPending}>
              <Save />
              Kaydet
            </Button>
          )}
        </div>
        {save.error && <pre className="max-h-32 overflow-auto whitespace-pre-wrap border-b bg-danger/5 px-4 py-2 font-mono text-xs text-danger">{errorMessage(save.error)}</pre>}
        <div className="min-h-0 flex-1">
          {q.isError ? <p className="p-4 text-[13px] text-danger">{errorMessage(q.error)}</p> : !f ? <Skeleton className="m-4 h-40" /> : <CodeArea value={text} onChange={setText} onSave={doSave} readOnly={!f.editable} />}
        </div>
      </DialogContent>
      <ConfirmDialog open={discard} onOpenChange={setDiscard} title="Kaydedilmemiş değişiklikler var" description="Kapatırsanız değişiklikler kaybolur." confirmLabel="Kaydetmeden kapat" onConfirm={onClose} />
    </Dialog>
  );
}
