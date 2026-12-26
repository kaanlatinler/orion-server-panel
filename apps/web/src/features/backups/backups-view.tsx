'use client';
import { useQuery } from '@tanstack/react-query';
import { ArchiveRestore, Database, Download, FolderOpen, Globe, MoreHorizontal, Plus, RotateCcw, ServerCog, Trash2 } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage, startDownload } from '@/lib/api';
import { formatBytes, formatDateTime } from '@/lib/utils';
import { CreateBackupDialog } from './create-backup-dialog';
import { FoundBackups } from './found-backups';
import { RestoreDialog } from './restore-dialog';
import type { BackupItem, BackupKind, BackupList, JobState, RestoreItem } from './types';

const TRIGGER_LABEL: Record<BackupItem['trigger'], string> = { MANUAL: 'Manuel', SCHEDULED: 'Otomatik', PRE_RESTORE: 'Geri yükleme öncesi', PRE_DELETE: 'Silme öncesi' };
const running = (s: JobState) => s === 'QUEUED' || s === 'RUNNING';

function StatusBadge({ status, active }: { status: JobState; active: string }) {
  switch (status) {
    case 'SUCCEEDED':
      return <Badge tone="success">Tamamlandı</Badge>;
    case 'FAILED':
      return <Badge tone="danger">Başarısız</Badge>;
    case 'RUNNING':
      return (
        <Badge tone="warning" dot>
          {active}
        </Badge>
      );
    default:
      return <Badge>Sırada</Badge>;
  }
}

function kindLabel(b: BackupItem): string {
  if (b.kind === 'CONFIG') return 'Nginx, SSL, servis ve sistem ayarları';
  if (b.kind === 'DATABASE') return `${b.engine === 'postgres' ? 'PostgreSQL' : 'MySQL'} veritabanı`;
  if (b.siteKind === 'path') return 'Klasör';
  return b.siteKind === 'external' ? `Site dosyaları · ${b.sourcePath}` : 'Site dosyaları';
}

export function BackupsView() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const preset = params.get('new') ?? undefined;
  const [tab, setTab] = useState('panel');
  const [kind, setKind] = useState<BackupKind | null>(null);
  const [createOpen, setCreateOpen] = useState(!!preset);
  const [restoreFor, setRestoreFor] = useState<BackupItem | null>(null);
  const [deleteFor, setDeleteFor] = useState<BackupItem | null>(null);
  const q = useQuery({
    queryKey: ['backups'],
    queryFn: () => api<BackupList>('/backups'),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && (d.items.some((b) => running(b.status)) || d.restores.some((r) => running(r.status))) ? 2500 : 30_000;
    },
  });
  const items = q.data?.items ?? [];
  const restores = q.data?.restores ?? [];
  const current = restores.find((r) => running(r.status));

  // Bu sayfa açıkken biten geri yüklemeleri bir kez bildir.
  const seen = useRef(new Map<string, JobState>());
  useEffect(() => {
    for (const r of q.data?.restores ?? []) {
      const prev = seen.current.get(r.id);
      if (prev && running(prev) && r.status === 'SUCCEEDED') toast.success(r.message ?? 'Geri yükleme tamamlandı.');
      if (prev && running(prev) && r.status === 'FAILED') toast.error(`Geri yükleme başarısız: ${r.message ?? ''}`, { duration: 15_000 });
      seen.current.set(r.id, r.status);
    }
  }, [q.data]);

  const remove = useAction((b: BackupItem) => api(`/backups/${b.id}`, { method: 'DELETE' }), 'Yedek silindi.', ['backups']);
  const download = (b: BackupItem) => startDownload(`/backups/${b.id}/download`).catch((err) => toast.error(errorMessage(err)));
  const visible = kind ? items.filter((b) => b.kind === kind) : items;

  return (
    <PageContainer>
      <PageHeader
        title="Yedekler"
        description={
          <>
            Siteler, veritabanları ve sunucu yapılandırması. Geri yüklemeden önce mevcut hâlin yedeği otomatik alınır.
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
      {current && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[13px]">
          <RotateCcw className="size-4 animate-spin [animation-direction:reverse]" />
          Geri yükleme sürüyor: {current.target}. Diğer yedek işlemleri sırada bekler.
        </div>
      )}
      {q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="panel">Panel yedekleri{q.data ? ` (${items.length})` : ''}</TabsTrigger>
            <TabsTrigger value="found">Sunucuda bulunanlar</TabsTrigger>
            <TabsTrigger value="restores">Geri yükleme geçmişi</TabsTrigger>
          </TabsList>
          <TabsContent value="panel">
            <div className="mb-3 flex w-fit rounded-md border p-0.5 text-xs">
              {(
                [
                  [null, 'Tümü'],
                  ['FILES', 'Dosyalar'],
                  ['DATABASE', 'Veritabanları'],
                  ['CONFIG', 'Yapılandırma'],
                ] as Array<[BackupKind | null, string]>
              ).map(([k, label]) => (
                <button key={label} type="button" onClick={() => setKind(k)} className={`rounded px-2.5 py-1 transition-colors ${kind === k ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                  {label}
                </button>
              ))}
            </div>
            <Card className="overflow-hidden">
              {q.isPending ? (
                <Skeleton className="m-4 h-40" />
              ) : visible.length === 0 ? (
                <EmptyState
                  icon={ArchiveRestore}
                  title="Panelden alınmış yedek yok"
                  description="Bir siteyi, veritabanını veya sunucu yapılandırmasını yedekleyin. Günlük otomatik yedeği Ayarlar > Yedekleme bölümünden açabilirsiniz."
                  action={
                    <Button variant="secondary" onClick={() => setCreateOpen(true)}>
                      <Plus />
                      Yedek al
                    </Button>
                  }
                />
              ) : (
                <Table>
                  <THead>
                    <TR>
                      <TH>Hedef</TH>
                      <TH>Kaynak</TH>
                      <TH>Durum</TH>
                      <TH className="text-right">Boyut</TH>
                      <TH>Tarih</TH>
                      <TH className="w-12" />
                    </TR>
                  </THead>
                  <TBody>
                    {visible.map((b) => {
                      const Icon = b.kind === 'DATABASE' ? Database : b.kind === 'CONFIG' ? ServerCog : b.siteKind === 'path' ? FolderOpen : Globe;
                      return (
                        <TR key={b.id}>
                          <TD className="py-2">
                            <div className="flex items-center gap-2">
                              <Icon className="size-4 shrink-0 text-muted-foreground" />
                              <div className="min-w-0">
                                <div className="text-[13px] font-medium">{b.displayTarget}</div>
                                <div className="text-xs text-muted-foreground">
                                  {kindLabel(b)}
                                  {b.note && <> · {b.note}</>}
                                  {b.restoredAt && <> · Son geri yükleme {formatDateTime(b.restoredAt)}</>}
                                </div>
                                {b.status === 'FAILED' && b.error && <div className="mt-1 max-w-xl text-xs text-danger">{b.error}</div>}
                              </div>
                            </div>
                          </TD>
                          <TD className="text-muted-foreground">{TRIGGER_LABEL[b.trigger]}</TD>
                          <TD>
                            <StatusBadge status={b.status} active="Alınıyor" />
                          </TD>
                          <TD className="whitespace-nowrap text-right font-mono text-xs">{b.sizeBytes !== null ? formatBytes(b.sizeBytes) : '—'}</TD>
                          <TD className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(b.createdAt)}</TD>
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
                                    <DropdownMenuItem onSelect={() => void download(b)}>
                                      <Download />
                                      İndir{b.kind === 'CONFIG' && ' (özel anahtar içerir)'}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem disabled={!!current} onSelect={() => setRestoreFor(b)}>
                                      <ArchiveRestore />
                                      Geri yükle
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                  </>
                                )}
                                <DropdownMenuItem className="text-danger focus:text-danger" disabled={running(b.status)} onSelect={() => setDeleteFor(b)}>
                                  <Trash2 />
                                  Sil
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </Table>
              )}
            </Card>
          </TabsContent>
          <TabsContent value="found">
            <FoundBackups busy={!!current} onStarted={() => setTab('restores')} />
          </TabsContent>
          <TabsContent value="restores">
            <RestoreHistory items={restores} />
          </TabsContent>
        </Tabs>
      )}

      {createOpen && (
        <CreateBackupDialog
          preset={preset}
          onClose={() => {
            setCreateOpen(false);
            if (preset) router.replace(pathname, { scroll: false });
          }}
        />
      )}
      {restoreFor && <RestoreDialog backup={restoreFor} onClose={() => setRestoreFor(null)} />}
      <ConfirmDialog
        open={!!deleteFor}
        onOpenChange={(o) => !o && setDeleteFor(null)}
        title="Yedek silinsin mi?"
        description={`${deleteFor?.displayTarget ?? ''} için ${deleteFor ? formatDateTime(deleteFor.createdAt) : ''} tarihli yedek kalıcı olarak silinecek.`}
        confirmLabel="Sil"
        loading={remove.isPending}
        onConfirm={() => deleteFor && remove.mutate(deleteFor, { onSuccess: () => setDeleteFor(null) })}
      />
    </PageContainer>
  );
}

function RestoreHistory({ items }: { items: RestoreItem[] }) {
  if (!items.length)
    return (
      <Card>
        <EmptyState icon={RotateCcw} title="Henüz geri yükleme yapılmadı" description="Yapılan her geri yükleme, sonucu ve başlatan kullanıcıyla burada listelenir." />
      </Card>
    );
  return (
    <Card className="overflow-hidden">
      <Table>
        <THead>
          <TR>
            <TH>Hedef</TH>
            <TH>Durum</TH>
            <TH>Sonuç</TH>
            <TH>Başlatan</TH>
            <TH>Başlangıç</TH>
            <TH>Bitiş</TH>
          </TR>
        </THead>
        <TBody>
          {items.map((r) => (
            <TR key={r.id}>
              <TD className="py-2">
                <div className="text-[13px] font-medium">{r.target}</div>
                {r.sourceFile && <div className="break-all font-mono text-[11px] text-muted-foreground">{r.sourceFile}</div>}
              </TD>
              <TD>
                <StatusBadge status={r.status} active="Sürüyor" />
              </TD>
              <TD className={r.status === 'FAILED' ? 'max-w-md py-2 text-xs text-danger' : 'max-w-md py-2 text-xs text-muted-foreground'}>{r.message ?? '—'}</TD>
              <TD className="text-[13px] text-muted-foreground">{r.username ?? '—'}</TD>
              <TD className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(r.startedAt)}</TD>
              <TD className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(r.finishedAt)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}
