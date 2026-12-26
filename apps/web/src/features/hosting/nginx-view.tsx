'use client';
import { useQuery } from '@tanstack/react-query';
import { Eye, History, MoreHorizontal, Pencil, Plus, Power, PowerOff, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage } from '@/lib/api';
import type { ConfigChange, ConfigSnapshot, NginxFile } from '@/lib/types';
import { formatBytes, formatDateTime } from '@/lib/utils';
import { CodeArea } from '../files/code-area';
import { NginxEditor, OWNER_LABEL } from './nginx-editor';

const KEYS = ['nginx-files', 'external-sites', 'config-snapshots'];
const TEMPLATE = `server {
    listen 80;
    listen [::]:80;
    server_name ornek.com;
    root /var/www/ornek.com;
    index index.html;

    location / {
        try_files $uri $uri/ =404;
    }
}
`;

export function NginxView() {
  const files = useQuery({ queryKey: ['nginx-files'], queryFn: () => api<{ items: NginxFile[] }>('/server-config/nginx').then((r) => r.items) });
  const [edit, setEdit] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [remove, setRemove] = useState<NginxFile | null>(null);
  const enable = useAction((v: { path: string; enabled: boolean }) => api('/server-config/nginx/enable', { method: 'POST', body: v }), (_r, v) => (v.enabled ? 'Etkinleştirildi.' : 'Devre dışı bırakıldı.'), KEYS);
  const del = useAction((path: string) => api('/server-config/nginx/delete', { method: 'POST', body: { path } }), 'Dosya silindi; önceki hâli Geçmiş sekmesinde.', KEYS);
  return (
    <PageContainer>
      <PageHeader
        title="Nginx"
        description="Nginx'in kullandığı tüm yapılandırma dosyaları. Her değişiklik önce yedeklenir, test edilir, hata varsa geri alınır."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus />
            Yeni dosya
          </Button>
        }
      />
      <Tabs defaultValue="files">
        <TabsList>
          <TabsTrigger value="files">Dosyalar{files.data ? ` (${files.data.length})` : ''}</TabsTrigger>
          <TabsTrigger value="history">Geçmiş</TabsTrigger>
        </TabsList>
        <TabsContent value="files">
          {files.isError && <ErrorState message={errorMessage(files.error)} onRetry={() => void files.refetch()} />}
          {files.isPending && <Skeleton className="h-64 w-full" />}
          {files.data && (
            <Card className="overflow-hidden">
              <Table>
                <THead>
                  <TR>
                    <TH>Dosya</TH>
                    <TH>Adresler</TH>
                    <TH>Durum</TH>
                    <TH>Kaynak</TH>
                    <TH className="text-right">Boyut</TH>
                    <TH>Değiştirilme</TH>
                    <TH className="w-10" />
                  </TR>
                </THead>
                <TBody>
                  {files.data.map((f) => (
                    <TR key={f.path}>
                      <TD>
                        <button type="button" className="text-left font-mono text-xs hover:underline" onClick={() => setEdit(f.path)}>
                          {f.path}
                        </button>
                        {f.error && <div className="max-w-md text-xs text-danger">{f.error}</div>}
                      </TD>
                      <TD className="max-w-72 truncate text-xs text-muted-foreground" title={f.hostnames.join(', ')}>
                        {f.hostnames.join(', ') || '—'}
                      </TD>
                      <TD>{f.enabled ? <Badge tone="success">Etkin</Badge> : <Badge>Devre dışı</Badge>}</TD>
                      <TD className="text-xs text-muted-foreground">{OWNER_LABEL[f.owner]}</TD>
                      <TD className="whitespace-nowrap text-right text-xs text-muted-foreground">{formatBytes(f.size)}</TD>
                      <TD className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(f.modTime)}</TD>
                      <TD>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" aria-label={`${f.name} işlemleri`}>
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setEdit(f.path)}>
                              {f.editable ? <Pencil /> : <Eye />}
                              {f.editable ? 'Düzenle' : 'Görüntüle'}
                            </DropdownMenuItem>
                            {f.removable && (
                              <>
                                <DropdownMenuItem onSelect={() => enable.mutate({ path: f.path, enabled: !f.enabled })}>
                                  {f.enabled ? <PowerOff /> : <Power />}
                                  {f.enabled ? 'Devre dışı bırak' : 'Etkinleştir'}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setRemove(f)}>
                                  <Trash2 />
                                  Sil
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </Card>
          )}
        </TabsContent>
        <TabsContent value="history">
          <Snapshots />
        </TabsContent>
      </Tabs>
      {edit && <NginxEditor path={edit} onClose={() => setEdit(null)} />}
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
      <ConfirmDialog
        open={!!remove}
        onOpenChange={(o) => !o && setRemove(null)}
        title={`${remove?.name} silinsin mi?`}
        description={`Bu dosyadaki adresler (${remove?.hostnames.join(', ') || 'yok'}) yayından kalkar. Site dosyaları silinmez.`}
        confirmLabel="Dosyayı sil"
        confirmText={remove?.name}
        loading={del.isPending}
        onConfirm={() => remove && del.mutate(remove.path, { onSuccess: () => setRemove(null) })}
      />
    </PageContainer>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [content, setContent] = useState(TEMPLATE);
  const [enable, setEnable] = useState(true);
  const create = useAction(() => api<ConfigChange>('/server-config/nginx', { method: 'POST', body: { name: name.trim(), content, enable } }), 'Oluşturuldu ve Nginx testi geçti.', KEYS);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[80vh] max-w-4xl flex-col overflow-hidden">
        <div className="space-y-3 border-b px-4 py-3 pr-12">
          <div>
            <DialogTitle>Yeni Nginx dosyası</DialogTitle>
            <DialogDescription>sites-available altında oluşturulur. Nginx testi geçmezse dosya kaldırılır.</DialogDescription>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Input className="w-64 font-mono" placeholder="ornek.com.conf" aria-label="Dosya adı" value={name} onChange={(e) => setName(e.target.value)} />
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={enable} onChange={(e) => setEnable(e.target.checked)} />
              Hemen etkinleştir
            </label>
            <span className="flex-1" />
            <Button size="sm" disabled={!name.trim()} loading={create.isPending} onClick={() => create.mutate(undefined, { onSuccess: onClose })}>
              Oluştur
            </Button>
          </div>
          {create.error && <pre className="max-h-24 overflow-auto whitespace-pre-wrap font-mono text-xs text-danger">{errorMessage(create.error)}</pre>}
        </div>
        <div className="min-h-0 flex-1">
          <CodeArea value={content} onChange={setContent} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Snapshots() {
  const q = useQuery({ queryKey: ['config-snapshots'], queryFn: () => api<{ items: ConfigSnapshot[] }>('/server-config/snapshots').then((r) => r.items) });
  const [view, setView] = useState<ConfigSnapshot | null>(null);
  const [restore, setRestore] = useState<ConfigSnapshot | null>(null);
  const run = useAction((id: string) => api(`/server-config/snapshots/${id}/restore`, { method: 'POST' }), 'Önceki hâline döndürüldü.', KEYS);
  if (q.isError) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  if (!q.data.length)
    return (
      <Card>
        <EmptyState icon={History} title="Henüz değişiklik yok" description="Panelden yapılan her yapılandırma değişikliğinden önce dosyanın eski hâli burada saklanır." />
      </Card>
    );
  return (
    <Card className="overflow-hidden">
      <Table>
        <THead>
          <TR>
            <TH>Tarih</TH>
            <TH>Dosya</TH>
            <TH>İşlem</TH>
            <TH className="w-40" />
          </TR>
        </THead>
        <TBody>
          {q.data.map((s) => (
            <TR key={s.id}>
              <TD className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(s.time)}</TD>
              <TD className="font-mono text-xs">{s.path}</TD>
              <TD className="text-[13px]">{s.reason}</TD>
              <TD className="whitespace-nowrap text-right">
                <Button variant="ghost" size="sm" onClick={() => setView(s)}>
                  <Eye />
                  Gör
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setRestore(s)}>
                  <RotateCcw />
                  Geri al
                </Button>
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {view && <SnapshotDialog snapshot={view} onClose={() => setView(null)} />}
      <ConfirmDialog
        open={!!restore}
        onOpenChange={(o) => !o && setRestore(null)}
        title="Dosya bu hâline döndürülsün mü?"
        description={
          <>
            <span className="font-mono">{restore?.path}</span> dosyası {restore && formatDateTime(restore.time)} tarihindeki içeriğine döner. Şu anki hâli de saklanır. Test başarısız olursa hiçbir şey değişmez.
          </>
        }
        confirmLabel="Geri al"
        loading={run.isPending}
        onConfirm={() => restore && run.mutate(restore.id, { onSuccess: () => setRestore(null) })}
      />
    </Card>
  );
}

function SnapshotDialog({ snapshot, onClose }: { snapshot: ConfigSnapshot; onClose: () => void }) {
  const q = useQuery({ queryKey: ['config-snapshot', snapshot.id], queryFn: () => api<{ content: string }>(`/server-config/snapshots/${snapshot.id}`), gcTime: 0, retry: false });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[80vh] max-w-4xl flex-col overflow-hidden">
        <div className="border-b px-4 py-3 pr-12">
          <DialogTitle className="font-mono text-[13px]">{snapshot.path}</DialogTitle>
          <DialogDescription>
            {formatDateTime(snapshot.time)} · {snapshot.reason}
          </DialogDescription>
        </div>
        <div className="min-h-0 flex-1">{q.isError ? <p className="p-4 text-[13px] text-danger">{errorMessage(q.error)}</p> : q.data ? <CodeArea value={q.data.content} readOnly /> : <Skeleton className="m-4 h-40" />}</div>
      </DialogContent>
    </Dialog>
  );
}
