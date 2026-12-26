'use client';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Info, Loader2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/switch';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage } from '@/lib/api';
import type { ArchiveCheck } from '@/lib/types';
import { formatBytes, formatDateTime } from '@/lib/utils';
import type { BackupItem, BackupTargets, RestoreCheck } from './types';

export function CheckSummary({ check }: { check: ArchiveCheck }) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {check.type === 'archive' ? `${check.entries.toLocaleString('tr-TR')} öğe, ` : ''}
        açılmış boyutu {formatBytes(check.bytes)}, diskte boş alan {formatBytes(check.freeBytes)}
      </p>
      {check.sample.length > 0 && <pre className="max-h-28 overflow-auto rounded-md border bg-surface-2 p-2 font-mono text-[11px] text-muted-foreground">{check.sample.join('\n')}</pre>}
    </div>
  );
}

/** Önce yedeği ve hedefi denetler; sorun yoksa hedef adı yazılarak geri yükleme başlatılır. */
export function RestoreDialog({ backup, onClose }: { backup: BackupItem; onClose: () => void }) {
  const [typed, setTyped] = useState('');
  const [part, setPart] = useState('nginx');
  const isConfig = backup.kind === 'CONFIG';
  const check = useQuery({ queryKey: ['backup-check', backup.id], queryFn: () => api<RestoreCheck>(`/backups/${backup.id}/check`, { method: 'POST' }), gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false });
  const targets = useQuery({ queryKey: ['backup-targets'], queryFn: () => api<BackupTargets>('/backups/targets'), enabled: isConfig });
  const restore = useAction(() => api(`/backups/${backup.id}/restore`, { method: 'POST', body: isConfig ? { part } : {} }), 'Geri yükleme başladı. Önce mevcut hâlin yedeği alınıyor.', ['backups']);
  const expected = isConfig ? 'GERİ YÜKLE' : backup.target;
  const c = check.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (c?.ok && typed.trim() === expected) restore.mutate(undefined, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>Yedekten geri yükle</DialogTitle>
            <DialogDescription>
              {backup.displayTarget}, {formatDateTime(backup.createdAt)}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {check.isPending && (
              <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                Yedek dosyası ve hedef denetleniyor…
              </p>
            )}
            {check.isError && <p className="text-[13px] text-danger">{errorMessage(check.error)}</p>}
            {c && (
              <>
                <ul className="space-y-1.5 text-[13px]">
                  {c.check.ok && (
                    <li className="flex gap-2">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
                      Yedek dosyası sağlam; içeriği kayıtlı özetiyle aynı.
                    </li>
                  )}
                  {c.problems.map((p) => (
                    <li key={p} className="flex gap-2 text-danger">
                      <XCircle className="mt-0.5 size-4 shrink-0" />
                      {p}
                    </li>
                  ))}
                  {c.notes.map((n) => (
                    <li key={n} className="flex gap-2 text-muted-foreground">
                      <Info className="mt-0.5 size-4 shrink-0" />
                      {n}
                    </li>
                  ))}
                </ul>
                <CheckSummary check={c.check} />
              </>
            )}
            {c?.ok && (
              <>
                {isConfig && (
                  <div className="space-y-1.5">
                    <Label htmlFor="r-part">Geri yüklenecek bölüm</Label>
                    <Select id="r-part" value={part} onChange={(e) => setPart(e.target.value)}>
                      {(targets.data?.configParts ?? []).filter((p) => p.restorable).map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.label}
                        </option>
                      ))}
                    </Select>
                    <p className="text-xs text-muted-foreground">Diğer bölümler (kullanıcılar, SSH, veritabanı ayarları) otomatik geri yüklenmez; yedeği indirip elle uygulayabilirsiniz.</p>
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="r-confirm">
                    Onaylamak için <span className="break-all font-mono font-semibold">{expected}</span> yazın
                  </Label>
                  <Input id="r-confirm" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
                </div>
              </>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" variant="danger" disabled={!c?.ok || typed.trim() !== expected} loading={restore.isPending}>
              Geri yükle
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
