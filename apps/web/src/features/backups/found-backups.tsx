'use client';
import { useQuery } from '@tanstack/react-query';
import { Archive, Database, Download, FolderInput, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Select } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage, startDownload } from '@/lib/api';
import type { ArchiveCheck, FoundBackup } from '@/lib/types';
import { formatBytes, formatDateTime } from '@/lib/utils';
import { CheckSummary } from './restore-dialog';
import type { BackupTargets } from './types';

/** Panelin almadığı, sunucuda bulunan yedek dosyaları. Dosyaların kendisi hiç değiştirilmez. */
export function FoundBackups({ busy, onStarted }: { busy: boolean; onStarted: () => void }) {
  const q = useQuery({ queryKey: ['backups-found'], queryFn: () => api<{ items: FoundBackup[] }>('/backups/found').then((r) => r.items) });
  const [use, setUse] = useState<FoundBackup | null>(null);
  if (q.isError) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  if (!q.data.length)
    return (
      <Card>
        <EmptyState icon={Archive} title="Sunucuda başka yedek bulunamadı" description="/var/backups, /backup, /root, /home, /opt, /srv, /var/www ve /mnt altındaki arşivler ve veritabanı dökümleri taranır." />
      </Card>
    );
  return (
    <Card className="overflow-hidden">
      <Table>
        <THead>
          <TR>
            <TH>Dosya</TH>
            <TH>Tür</TH>
            <TH className="text-right">Boyut</TH>
            <TH>Tarih</TH>
            <TH className="w-52" />
          </TR>
        </THead>
        <TBody>
          {q.data.map((f) => (
            <TR key={f.path}>
              <TD className="py-2">
                <div className="text-[13px] font-medium">{f.name}</div>
                <div className="break-all font-mono text-[11px] text-muted-foreground">{f.path}</div>
              </TD>
              <TD className="whitespace-nowrap text-[13px] text-muted-foreground">{f.type === 'database' ? 'Veritabanı dökümü' : 'Dosya arşivi'}</TD>
              <TD className="text-right font-mono text-xs">{formatBytes(f.size)}</TD>
              <TD className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(f.modTime)}</TD>
              <TD className="whitespace-nowrap text-right">
                <Button variant="ghost" size="sm" onClick={() => void startDownload(`/fs/download?path=${encodeURIComponent(f.path)}`).catch((err) => toast.error(errorMessage(err)))}>
                  <Download />
                  İndir
                </Button>
                <Button variant="secondary" size="sm" disabled={!f.supported || busy} title={f.supported ? undefined : 'Bu biçim panelden açılamıyor; indirebilirsiniz.'} onClick={() => setUse(f)}>
                  {f.type === 'database' ? <Database /> : <FolderInput />}
                  {f.type === 'database' ? 'Geri yükle' : 'Klasöre aç'}
                </Button>
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {use && (
        <UseDialog
          file={use}
          onClose={() => setUse(null)}
          onStarted={() => {
            setUse(null);
            onStarted();
          }}
        />
      )}
    </Card>
  );
}

function UseDialog({ file, onClose, onStarted }: { file: FoundBackup; onClose: () => void; onStarted: () => void }) {
  const isDb = file.type === 'database';
  const check = useQuery({ queryKey: ['found-check', file.path], queryFn: () => api<ArchiveCheck>('/backups/found/check', { method: 'POST', body: { path: file.path } }), gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false });
  const targets = useQuery({ queryKey: ['backup-targets'], queryFn: () => api<BackupTargets>('/backups/targets'), enabled: isDb });
  const [picked, setPicked] = useState('');
  const [typed, setTyped] = useState('');
  const [to, setTo] = useState(`/root/geri-yukleme-${file.name.replace(/\.(tar\.gz|tgz|tar|zip)$/i, '')}`);
  const c = check.data;
  const databases = (targets.data?.databases ?? []).filter((d) => !c?.engine || d.engine === c.engine);
  const db = databases.find((d) => `${d.engine}:${d.name}` === picked);
  const run = useAction(
    () =>
      isDb
        ? api('/backups/found/restore', { method: 'POST', body: { path: file.path, engine: db!.engine, database: db!.name } })
        : api('/backups/found/extract', { method: 'POST', body: { path: file.path, to: to.trim() } }),
    isDb ? 'Geri yükleme başladı. Önce veritabanının yedeği alınıyor.' : 'Arşiv açılıyor.',
    ['backups'],
  );
  const ready = !!c?.ok && (isDb ? !!db && typed.trim() === db.name : to.trim().startsWith('/'));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) run.mutate(undefined, { onSuccess: onStarted });
          }}
        >
          <DialogHeader>
            <DialogTitle>{isDb ? 'Dökümü veritabanına aktar' : 'Arşivi klasöre aç'}</DialogTitle>
            <DialogDescription className="break-all font-mono">{file.path}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {check.isPending && (
              <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                Dosya denetleniyor…
              </p>
            )}
            {check.isError && <p className="text-[13px] text-danger">{errorMessage(check.error)}</p>}
            {c && !c.ok && <p className="text-[13px] text-danger">{c.error ?? 'Dosya kullanılamıyor.'}</p>}
            {c && <CheckSummary check={c} />}
            {c?.ok && isDb && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="f-db">Hedef veritabanı</Label>
                  <Select id="f-db" value={picked} onChange={(e) => setPicked(e.target.value)}>
                    <option value="">Seçin</option>
                    {databases.map((d) => (
                      <option key={`${d.engine}:${d.name}`} value={`${d.engine}:${d.name}`}>
                        {d.name}
                        {d.engine === 'postgres' ? ' (PostgreSQL)' : ''}
                      </option>
                    ))}
                  </Select>
                  <FieldHint>Veritabanının şu anki hâli önce yedeklenir. Aktarma başarısız olursa eski hâline otomatik döner.</FieldHint>
                </div>
                {db && (
                  <div className="space-y-1.5">
                    <Label htmlFor="f-confirm">
                      Onaylamak için <span className="font-mono font-semibold">{db.name}</span> yazın
                    </Label>
                    <Input id="f-confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
                  </div>
                )}
              </>
            )}
            {c?.ok && !isDb && (
              <div className="space-y-1.5">
                <Label htmlFor="f-to">Hedef klasör</Label>
                <Input id="f-to" className="font-mono" value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
                <FieldHint>Henüz var olmayan bir klasör yazın; mevcut dosyaların üzerine yazılmaz. Açılan dosyaları Dosya Yöneticisi ile taşıyabilirsiniz.</FieldHint>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" disabled={!ready} loading={run.isPending}>
              {isDb ? 'Geri yükle' : 'Arşivi aç'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
