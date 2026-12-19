'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, Database, Download, Globe, MoreHorizontal, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Select } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import { formatBytes, formatDateTime } from '@/lib/utils';

type Status = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
interface BackupItem {
  id: string;
  kind: 'FILES' | 'DATABASE' | 'FULL';
  target: string;
  displayTarget: string;
  trigger: 'MANUAL' | 'SCHEDULED' | 'PRE_RESTORE';
  note: string | null;
  status: Status;
  error: string | null;
  sizeBytes: number | null;
  createdAt: string;
  finishedAt: string | null;
  restoredAt: string | null;
}
interface RestoreState {
  backupId: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  message?: string;
  startedAt: string;
  finishedAt?: string;
}
interface BackupList {
  items: BackupItem[];
  totalBytes: number;
  restores: RestoreState[];
}
interface Targets {
  sites: { siteKind: 'domain' | 'subdomain'; siteId: string; hostname: string; displayName: string }[];
  databases: string[];
}

const triggerLabels: Record<BackupItem['trigger'], string> = { MANUAL: 'Manuel', SCHEDULED: 'Otomatik', PRE_RESTORE: 'Geri yükleme öncesi' };

function StatusBadge({ b }: { b: BackupItem }) {
  switch (b.status) {
    case 'SUCCEEDED':
      return <Badge tone="success">Tamamlandı</Badge>;
    case 'FAILED':
      return <Badge tone="danger">Başarısız</Badge>;
    case 'RUNNING':
      return (
        <Badge tone="warning" dot>
          Alınıyor
        </Badge>
      );
    default:
      return <Badge>Sırada</Badge>;
  }
}

export function BackupsView() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const kind = (params.get('kind') as 'FILES' | 'DATABASE' | null) ?? null;
  const qc = useQueryClient();
  const busy = useRef(false);
  const q = useQuery({
    queryKey: ['backups'],
    queryFn: () => api<BackupList>('/backups'),
    refetchInterval: () => (busy.current ? 2500 : 30_000),
  });
  const items = q.data?.items ?? [];
  busy.current = items.some((b) => b.status === 'QUEUED' || b.status === 'RUNNING') || (q.data?.restores ?? []).some((r) => r.status === 'RUNNING');

  // Biten geri yüklemeleri bir kez bildir.
  const seen = useRef<Record<string, string>>({});
  useEffect(() => {
    for (const r of q.data?.restores ?? []) {
      const prev = seen.current[r.backupId + r.startedAt];
      if (prev === 'RUNNING' && r.status === 'SUCCEEDED') toast.success(r.message ?? 'Geri yükleme tamamlandı.');
      if (prev === 'RUNNING' && r.status === 'FAILED') toast.error(`Geri yükleme başarısız: ${r.message ?? ''}`);
      seen.current[r.backupId + r.startedAt] = r.status;
    }
  }, [q.data]);

  const [createOpen, setCreateOpen] = useState(false);
  const [restoreFor, setRestoreFor] = useState<BackupItem | null>(null);
  const [deleteFor, setDeleteFor] = useState<BackupItem | null>(null);

  const restore = useMutation({
    mutationFn: (b: BackupItem) => api<RestoreState>(`/backups/${b.id}/restore`, { method: 'POST' }),
    onSuccess: (r) => {
      seen.current[r.backupId + r.startedAt] = 'RUNNING';
      toast.message('Geri yükleme başladı. Önce mevcut hâlin yedeği alınıyor.');
      setRestoreFor(null);
      void qc.invalidateQueries({ queryKey: ['backups'] });
    },
  });
  const remove = useMutation({
    mutationFn: (b: BackupItem) => api(`/backups/${b.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Yedek silindi.');
      setDeleteFor(null);
      void qc.invalidateQueries({ queryKey: ['backups'] });
    },
  });

  const visible = kind ? items.filter((b) => b.kind === kind) : items;
  const runningRestore = (q.data?.restores ?? []).find((r) => r.status === 'RUNNING');
  const setKind = (k: string | null) => router.replace(k ? `${pathname}?kind=${k}` : pathname, { scroll: false });

  return (
    <PageContainer>
      <PageHeader
        title="Yedekler"
        description={
          <>
            Site dosyaları ve veritabanı yedekleri. Geri yüklemeden önce mevcut hâlin yedeği otomatik alınır.
            {q.data && q.data.totalBytes > 0 && <> Toplam: {formatBytes(q.data.totalBytes)}.</>}
          </>
        }
        actions={
          <Button onClick={() => setCreateOpen(true)}>
            <Plus />
            Yedek al
          </Button>
        }
      />
      {runningRestore && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">
          <RotateCcw className="size-4 animate-spin [animation-direction:reverse]" />
          Geri yükleme sürüyor: {items.find((b) => b.id === runningRestore.backupId)?.displayTarget ?? ''}. Bu sırada başka yedek işlemi sıraya alınır.
        </div>
      )}
      <div className="mb-3 flex rounded-md border p-0.5 text-xs w-fit">
        {(
          [
            [null, 'Tümü'],
            ['FILES', 'Site dosyaları'],
            ['DATABASE', 'Veritabanları'],
          ] as Array<[string | null, string]>
        ).map(([k, label]) => (
          <button
            key={label}
            type="button"
            onClick={() => setKind(k)}
            className={`rounded px-2.5 py-1 transition-colors ${kind === k ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <tr>
                <TH>Hedef</TH>
                <TH>Kaynak</TH>
                <TH>Durum</TH>
                <TH className="text-right">Boyut</TH>
                <TH>Tarih</TH>
                <TH className="w-12" />
              </tr>
            </THead>
            <TBody>
              {q.isLoading &&
                Array.from({ length: 5 }).map((_, i) => (
                  <TR key={i}>
                    <TD colSpan={6}>
                      <Skeleton className="h-4 w-full" />
                    </TD>
                  </TR>
                ))}
              {visible.map((b) => (
                <TR key={b.id}>
                  <TD>
                    <div className="flex items-center gap-2">
                      {b.kind === 'DATABASE' ? <Database className="size-4 text-muted-foreground" /> : <Globe className="size-4 text-muted-foreground" />}
                      <div className="min-w-0">
                        <div className={b.kind === 'DATABASE' ? 'font-mono text-[13px]' : 'text-[13px] font-medium'}>{b.displayTarget}</div>
                        <div className="text-xs text-muted-foreground">
                          {b.kind === 'DATABASE' ? 'Veritabanı' : 'Site dosyaları'}
                          {b.note && <> · {b.note}</>}
                          {b.restoredAt && <> · Son geri yükleme {formatDateTime(b.restoredAt)}</>}
                        </div>
                        {b.status === 'FAILED' && b.error && <div className="mt-1 max-w-xl text-xs text-danger">{b.error}</div>}
                      </div>
                    </div>
                  </TD>
                  <TD className="text-muted-foreground">{triggerLabels[b.trigger]}</TD>
                  <TD>
                    <StatusBadge b={b} />
                  </TD>
                  <TD className="text-right font-mono text-xs tabular">{b.sizeBytes !== null ? formatBytes(b.sizeBytes) : '—'}</TD>
                  <TD className="text-xs text-muted-foreground">{formatDateTime(b.createdAt)}</TD>
                  <TD className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`${b.displayTarget} yedek işlemleri`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {b.status === 'SUCCEEDED' && (
                          <>
                            <DropdownMenuItem asChild>
                              <a href={`/api/v1/backups/${b.id}/download`}>
                                <Download />
                                İndir
                              </a>
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={!!runningRestore} onSelect={() => setRestoreFor(b)}>
                              <ArchiveRestore />
                              Geri yükle
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                          </>
                        )}
                        <DropdownMenuItem className="text-danger" disabled={b.status === 'RUNNING' || b.status === 'QUEUED'} onSelect={() => setDeleteFor(b)}>
                          <Trash2 />
                          Sil
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
          {q.data && visible.length === 0 && (
            <EmptyState
              icon={ArchiveRestore}
              title="Henüz yedek yok"
              description="Bir sitenin dosyalarını veya bir veritabanını yedekleyin. Otomatik günlük yedeği Ayarlar > Yedekleme'den açabilirsiniz."
              action={
                <Button variant="secondary" onClick={() => setCreateOpen(true)}>
                  <Plus />
                  Yedek al
                </Button>
              }
            />
          )}
        </Card>
      )}

      <CreateBackupDialog open={createOpen} onOpenChange={setCreateOpen} />
      <ConfirmDialog
        open={!!restoreFor}
        onOpenChange={(o) => {
          if (!o) {
            setRestoreFor(null);
            restore.reset();
          }
        }}
        title="Yedekten geri yüklensin mi?"
        description={
          restoreFor?.kind === 'DATABASE'
            ? `${restoreFor.target} veritabanı silinip ${formatDateTime(restoreFor.createdAt)} tarihli yedekteki hâliyle yeniden oluşturulacak. Kullanıcı yetkileri korunur. İşlemden önce mevcut hâlin yedeği otomatik alınır.`
            : `${restoreFor?.displayTarget ?? ''} sitesinin dosyaları ${restoreFor ? formatDateTime(restoreFor.createdAt) : ''} tarihli yedekteki hâliyle değiştirilecek. Loglar korunur. İşlemden önce mevcut dosyaların yedeği otomatik alınır.`
        }
        confirmLabel="Geri yükle"
        confirmText={restoreFor?.target}
        loading={restore.isPending}
        error={restore.error ? errorMessage(restore.error) : undefined}
        onConfirm={() => restoreFor && restore.mutate(restoreFor)}
      />
      <ConfirmDialog
        open={!!deleteFor}
        onOpenChange={(o) => {
          if (!o) {
            setDeleteFor(null);
            remove.reset();
          }
        }}
        title="Yedek silinsin mi?"
        description={`${deleteFor?.displayTarget ?? ''} için ${deleteFor ? formatDateTime(deleteFor.createdAt) : ''} tarihli yedek kalıcı olarak silinecek.`}
        confirmLabel="Sil"
        loading={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : undefined}
        onConfirm={() => deleteFor && remove.mutate(deleteFor)}
      />
    </PageContainer>
  );
}

function CreateBackupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const targets = useQuery({ queryKey: ['backup-targets'], queryFn: () => api<Targets>('/backups/targets'), enabled: open });
  const [type, setType] = useState<'site' | 'database'>('site');
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!open) return;
    setNote('');
    setTarget('');
  }, [open]);
  const t = targets.data;
  const options = type === 'site' ? (t?.sites ?? []).map((s) => ({ value: `${s.siteKind}:${s.siteId}`, label: s.displayName })) : (t?.databases ?? []).map((d) => ({ value: d, label: d }));
  const value = target || options[0]?.value || '';

  const create = useMutation({
    mutationFn: () => {
      const body =
        type === 'site'
          ? { type, siteKind: value.split(':')[0], siteId: value.split(':')[1], note: note || undefined }
          : { type, name: value, note: note || undefined };
      return api('/backups', { method: 'POST', body });
    },
    onSuccess: () => {
      toast.success('Yedekleme başladı.');
      onOpenChange(false);
      void qc.invalidateQueries({ queryKey: ['backups'] });
    },
  });

  return (
    <Dialog open={open} onOpenChange={(o) => (onOpenChange(o), create.reset())}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (value) create.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>Yedek al</DialogTitle>
            <DialogDescription>Yedek arka planda alınır; bu sırada panelde çalışmaya devam edebilirsiniz.</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <div className="flex rounded-md border p-0.5 text-xs w-fit">
              {(
                [
                  ['site', 'Site dosyaları'],
                  ['database', 'Veritabanı'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setType(k);
                    setTarget('');
                  }}
                  className={`rounded px-2.5 py-1 transition-colors ${type === k ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="b-target">{type === 'site' ? 'Site' : 'Veritabanı'}</Label>
              <Select id="b-target" value={value} onChange={(e) => setTarget(e.target.value)} disabled={!options.length}>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
              {t && !options.length && (
                <FieldHint>{type === 'site' ? 'Henüz site yok.' : 'Panelin yönettiği veritabanı yok. Veritabanları sayfasından oluşturun veya panele bağlayın.'}</FieldHint>
              )}
              {type === 'site' && <FieldHint>Site dizininin tamamı yedeklenir; logs ve tmp hariç.</FieldHint>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="b-note">Not (isteğe bağlı)</Label>
              <Input id="b-note" maxLength={255} placeholder="Örn. güncelleme öncesi" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            {create.error && <p className="text-xs text-danger">{errorMessage(create.error)}</p>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Vazgeç
            </Button>
            <Button type="submit" disabled={!value} loading={create.isPending}>
              Yedeklemeyi başlat
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
