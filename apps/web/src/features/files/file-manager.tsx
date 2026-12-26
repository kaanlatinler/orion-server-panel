'use client';
import {
  ChevronRight,
  Download,
  File,
  FileArchive,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Home,
  Link2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox, Select } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import { uploadWithProgress } from '@/lib/upload';
import { cn } from '@/lib/utils';
import { formatDateTime } from '../hosting/format';
import { formatBytes } from '../websites/labels';
import { EditorDialog } from './editor-dialog';
import { ServerFiles } from './server-files';
import { downloadUrl, filesBase, type FileSite, type FsEntry, useDir, useFileSites, useFsAction } from './queries';

const join = (dir: string, name: string) => (dir === '' || dir === '.' ? name : `${dir}/${name}`);
const parent = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const isZip = (n: string) => /\.zip$/i.test(n);
const NAME_OK = (v: string) => !!v.trim() && !/[/\\\x00-\x1f\x7f]/.test(v) && v !== '.' && v !== '..';

/** İki görünüm: sunucunun tamamı ("/" dahil) ve yalnızca tek bir sitenin dizini (site kullanıcısıyla). */
export function FileManager() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const view = params.get('view') === 'site' || params.has('site') ? 'site' : 'server';
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Dosya Yöneticisi"
        description={
          view === 'server'
            ? 'Sunucunun tüm dosya sistemi. İşlemler root yetkisiyle yapılır; panelin kendisi ve kritik sistem dosyaları korunur.'
            : 'Yalnızca seçilen sitenin dizini. İşlemler site kullanıcısıyla yapılır.'
        }
        actions={
          <div className="flex w-fit rounded-md border p-0.5 text-xs">
            {(
              [
                ['server', 'Tüm sunucu'],
                ['site', 'Site bazında'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => router.push(k === 'site' ? `${pathname}?view=site` : pathname, { scroll: false })}
                className={`rounded px-2.5 py-1 transition-colors ${view === k ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {label}
              </button>
            ))}
          </div>
        }
      />
      {view === 'server' ? <ServerFiles /> : <SiteFiles />}
    </PageContainer>
  );
}

function SiteFiles() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const sites = useFileSites();
  const siteKey = params.get('site') ?? '';
  const dir = (params.get('path') ?? '').replace(/^\/+|\/+$/g, '');
  const site = sites.data?.find((s) => `${s.kind}:${s.id}` === siteKey);

  // Varsayılan: ilk site ve onun document root'u.
  useEffect(() => {
    if (!siteKey && sites.data?.length) {
      const s = sites.data[0]!;
      navigate(s, s.documentRoot.slice(s.rootPath.length + 1));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteKey, sites.data]);

  const navigate = (s: FileSite, p: string) => {
    const qs = new URLSearchParams({ view: 'site', site: `${s.kind}:${s.id}` });
    if (p) qs.set('path', p);
    router.push(`${pathname}?${qs.toString()}`, { scroll: false });
  };

  return (
    <div className="space-y-4">
      {!!sites.data?.length && (
        <Select
          className="w-72"
          aria-label="Site"
          value={siteKey}
          onChange={(e) => {
            const s = sites.data.find((x) => `${x.kind}:${x.id}` === e.target.value);
            if (s) navigate(s, s.documentRoot.slice(s.rootPath.length + 1));
          }}
        >
          {sites.data.map((s) => (
            <option key={`${s.kind}:${s.id}`} value={`${s.kind}:${s.id}`}>
              {s.displayName}
            </option>
          ))}
        </Select>
      )}
      {sites.isError && <ErrorState message={errorMessage(sites.error)} onRetry={() => void sites.refetch()} />}
      {sites.isPending && <Skeleton className="h-96 w-full" />}
      {sites.data?.length === 0 && (
        <Card>
          <EmptyState icon={FolderOpen} title="Panelden eklenen site yok" description="Sunucudaki tüm dosyalar için “Tüm sunucu” görünümünü kullanın." />
        </Card>
      )}
      {site && <Browser key={siteKey} site={site} dir={dir} onNavigate={(p) => navigate(site, p)} />}
    </div>
  );
}

type DialogState =
  | { kind: 'mkdir' }
  | { kind: 'touch' }
  | { kind: 'rename'; entry: FsEntry }
  | { kind: 'zip'; paths: string[] }
  | { kind: 'unzip'; entry: FsEntry }
  | { kind: 'delete'; paths: string[] }
  | null;

function Browser({ site, dir, onNavigate }: { site: FileSite; dir: string; onNavigate: (p: string) => void }) {
  const list = useDir(site, dir);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<DialogState>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [extract, setExtract] = useState(true);
  const [uploads, setUploads] = useState<{ name: string; pct: number }[]>([]);
  const [drag, setDrag] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const base = filesBase(site);
  useEffect(() => setSelected(new Set()), [dir]);

  const entries = list.data?.entries ?? [];
  const writable = list.data?.writable ?? false;
  const selPaths = [...selected].map((n) => join(dir, n));
  const allSelected = entries.length > 0 && selected.size === entries.length;
  const segs = dir ? dir.split('/') : [];

  const upload = async (files: File[]) => {
    if (!files.length) return;
    if (!dir || dir === 'logs' || dir.startsWith('logs/')) {
      toast.error('Site kök dizinine ve logs dizinine dosya yüklenemez; bir alt klasör açın.');
      return;
    }
    for (const file of files) {
      setUploads((u) => [...u, { name: file.name, pct: 0 }]);
      try {
        const qs = new URLSearchParams({ path: dir, extract: extract && isZip(file.name) ? '1' : '0' });
        const r = await uploadWithProgress<{ files: number; extracted: boolean }>(`/api/v1${base}/upload?${qs.toString()}`, file, (pct) =>
          setUploads((u) => u.map((x) => (x.name === file.name ? { ...x, pct } : x))),
        );
        toast.success(r.extracted ? `${file.name} açıldı (${r.files} dosya).` : `${file.name} yüklendi.`);
      } catch (err) {
        toast.error(`${file.name}: ${errorMessage(err)}`, { duration: 10_000 });
      } finally {
        setUploads((u) => u.filter((x) => x.name !== file.name));
      }
    }
    void list.refetch();
    if (fileInput.current) fileInput.current.value = '';
  };

  const open = (e: FsEntry) => {
    if (e.type === 'dir') onNavigate(join(dir, e.name));
    else if (e.type === 'file') setEditing(join(dir, e.name));
  };

  return (
    <Card
      className={cn('overflow-hidden', drag && 'ring-2 ring-primary/50')}
      onDragOver={(e) => {
        if (!writable) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (writable) void upload(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <nav aria-label="Konum" className="flex min-w-0 flex-wrap items-center gap-0.5 font-mono text-xs">
          <button type="button" onClick={() => onNavigate('')} className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-muted-foreground hover:bg-muted hover:text-foreground">
            <Home className="size-3.5" />
            {site.rootPath}
          </button>
          {segs.map((s, i) => (
            <span key={i} className="inline-flex items-center">
              <ChevronRight className="size-3 text-muted-foreground" />
              <button
                type="button"
                onClick={() => onNavigate(segs.slice(0, i + 1).join('/'))}
                className={cn('rounded px-1.5 py-1 hover:bg-muted', i === segs.length - 1 ? 'text-foreground' : 'text-muted-foreground')}
              >
                {s}
              </button>
            </span>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: 'mkdir' })} disabled={!writable}>
            <FolderPlus />
            Klasör
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setDialog({ kind: 'touch' })} disabled={!writable}>
            <FilePlus />
            Dosya
          </Button>
          <label className="ml-1 flex items-center gap-1.5 text-xs text-muted-foreground" title="Yüklenen ZIP dosyalarını bu dizine aç">
            <Checkbox checked={extract} onChange={(e) => setExtract(e.target.checked)} />
            ZIP&apos;i aç
          </label>
          <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()} disabled={!writable || uploads.length > 0} loading={uploads.length > 0}>
            <Upload />
            Yükle
          </Button>
          <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => void upload(Array.from(e.target.files ?? []))} />
          <Button variant="ghost" size="icon-sm" aria-label="Yenile" onClick={() => void list.refetch()}>
            <RefreshCw className={list.isFetching ? 'animate-spin' : ''} />
          </Button>
        </div>
      </div>

      {uploads.length > 0 && (
        <div className="space-y-1 border-b bg-surface-2 px-3 py-2">
          {uploads.map((u) => (
            <div key={u.name} className="flex items-center gap-3 text-xs">
              <span className="w-48 truncate">{u.name}</span>
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary transition-[width]" style={{ width: `${u.pct}%` }} />
              </div>
              <span className="w-24 text-right text-muted-foreground">{u.pct < 100 ? `%${u.pct}` : 'işleniyor…'}</span>
            </div>
          ))}
        </div>
      )}

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-accent/40 px-3 py-1.5 text-[13px]">
          <span className="font-medium">{selected.size} öğe seçili</span>
          <span className="flex-1" />
          {selected.size === 1 && (
            <Button variant="ghost" size="sm" asChild>
              <a href={downloadUrl(site, selPaths[0]!)}>
                <Download />
                İndir
              </a>
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={!writable} onClick={() => setDialog({ kind: 'zip', paths: selPaths })}>
            <FileArchive />
            ZIP oluştur
          </Button>
          <Button variant="ghost" size="sm" className="text-danger hover:text-danger" onClick={() => setDialog({ kind: 'delete', paths: selPaths })}>
            <Trash2 />
            Sil
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
            Seçimi kaldır
          </Button>
        </div>
      )}

      {list.data && !writable && (
        <div className="border-b px-3 py-2 text-xs text-muted-foreground">
          Bu dizin salt okunur. {dir === '' ? 'Site kök dizinine dosya eklenemez; ' : ''}
          {dir === '' ? (
            <>
              dosyaları <span className="font-mono">public_html</span> veya <span className="font-mono">app</span> gibi bir alt dizinde yönetin.
            </>
          ) : (
            'Nginx logları yalnızca görüntülenebilir.'
          )}
        </div>
      )}

      {list.isError ? (
        <div className="p-4">
          <ErrorState message={errorMessage(list.error)} onRetry={() => void list.refetch()} />
          {dir && (
            <Button variant="link" size="sm" onClick={() => onNavigate(parent(dir))}>
              Üst dizine dön
            </Button>
          )}
        </div>
      ) : !list.data ? (
        <div className="space-y-2 p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-7 w-full" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={FolderOpen}
          title="Bu klasör boş"
          description={writable ? 'Dosyaları buraya sürükleyip bırakabilir veya Yükle düğmesini kullanabilirsiniz.' : 'Bu dizinde dosya yok.'}
        />
      ) : (
        <Table>
          <THead>
            <TR>
              <TH className="w-8">
                <Checkbox
                  aria-label="Tümünü seç"
                  checked={allSelected}
                  onChange={(e) => setSelected(e.target.checked ? new Set(entries.map((x) => x.name)) : new Set())}
                />
              </TH>
              <TH>Ad</TH>
              <TH className="w-24 text-right">Boyut</TH>
              <TH className="w-36">İzinler</TH>
              <TH className="w-40">Sahip</TH>
              <TH className="w-40">Değiştirilme</TH>
              <TH className="w-10" />
            </TR>
          </THead>
          <TBody>
            {dir && (
              <TR className="cursor-pointer" onDoubleClick={() => onNavigate(parent(dir))}>
                <TD />
                <TD colSpan={6}>
                  <button type="button" className="inline-flex items-center gap-2 text-[13px] text-muted-foreground hover:text-foreground" onClick={() => onNavigate(parent(dir))}>
                    <Folder className="size-4" />
                    ..
                  </button>
                </TD>
              </TR>
            )}
            {entries.map((e) => {
              const p = join(dir, e.name);
              const checked = selected.has(e.name);
              const Icon = e.type === 'dir' ? Folder : e.type === 'symlink' ? Link2 : isZip(e.name) ? FileArchive : File;
              return (
                <TR key={e.name} className={cn(checked && 'bg-accent/30')} onDoubleClick={() => open(e)}>
                  <TD>
                    <Checkbox
                      aria-label={`${e.name} seç`}
                      checked={checked}
                      onChange={(ev) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (ev.target.checked) n.add(e.name);
                          else n.delete(e.name);
                          return n;
                        })
                      }
                    />
                  </TD>
                  <TD className="max-w-0">
                    <button
                      type="button"
                      onClick={() => open(e)}
                      disabled={e.type === 'symlink' || e.type === 'other'}
                      className="inline-flex max-w-full items-center gap-2 text-left text-[13px] hover:underline disabled:no-underline"
                      title={e.target ? `${e.name} → ${e.target}` : e.name}
                    >
                      <Icon className={cn('size-4 shrink-0', e.type === 'dir' ? 'text-primary' : 'text-muted-foreground')} />
                      <span className="truncate">{e.name}</span>
                      {e.target && <span className="truncate text-xs text-muted-foreground">→ {e.target}</span>}
                    </button>
                  </TD>
                  <TD className="text-right text-xs text-muted-foreground">{e.type === 'file' ? formatBytes(e.size) : '—'}</TD>
                  <TD className="font-mono text-xs text-muted-foreground" title={e.octal}>
                    {e.mode} <span className="text-muted-foreground/60">{e.octal}</span>
                  </TD>
                  <TD className="truncate text-xs text-muted-foreground">
                    {e.owner}:{e.group}
                  </TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(e.modTime)}</TD>
                  <TD>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`${e.name} işlemleri`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {e.type === 'dir' && (
                          <DropdownMenuItem onSelect={() => open(e)}>
                            <FolderOpen />
                            Aç
                          </DropdownMenuItem>
                        )}
                        {e.type === 'file' && (
                          <DropdownMenuItem onSelect={() => open(e)}>
                            <Pencil />
                            Düzenle
                          </DropdownMenuItem>
                        )}
                        {(e.type === 'file' || e.type === 'dir') && (
                          <DropdownMenuItem asChild>
                            <a href={downloadUrl(site, p)}>
                              <Download />
                              {e.type === 'dir' ? 'ZIP olarak indir' : 'İndir'}
                            </a>
                          </DropdownMenuItem>
                        )}
                        {e.type === 'file' && isZip(e.name) && (
                          <DropdownMenuItem disabled={!writable} onSelect={() => setDialog({ kind: 'unzip', entry: e })}>
                            <FileArchive />
                            Arşivi aç
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem disabled={!writable} onSelect={() => setDialog({ kind: 'rename', entry: e })}>
                          <Pencil />
                          Yeniden adlandır / taşı
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-danger focus:text-danger" disabled={!writable} onSelect={() => setDialog({ kind: 'delete', paths: [p] })}>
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
      {list.data?.truncated && <p className="border-t px-3 py-2 text-xs text-warning">Bu dizinde çok fazla öğe var; yalnızca ilk 5000 öğe gösteriliyor.</p>}

      <Dialogs site={site} dir={dir} dialog={dialog} onClose={() => setDialog(null)} onDone={() => setSelected(new Set())} />
      <EditorDialog site={site} path={editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

function Dialogs({ site, dir, dialog, onClose, onDone }: { site: FileSite; dir: string; dialog: DialogState; onClose: () => void; onDone: () => void }) {
  const base = filesBase(site);
  const create = useFsAction(
    (v: { name: string; type: 'file' | 'dir' }) => api(`${base}/create`, { method: 'POST', body: { dir, ...v } }),
    (_r, v) => (v.type === 'dir' ? `${v.name} klasörü oluşturuldu.` : `${v.name} oluşturuldu.`),
  );
  const rename = useFsAction((v: { path: string; to: string }) => api(`${base}/rename`, { method: 'POST', body: v }), 'Taşındı.');
  const zip = useFsAction((v: { paths: string[]; to: string }) => api<{ count: number; path: string }>(`${base}/zip`, { method: 'POST', body: v }), (r) => `${r.path} oluşturuldu (${r.count} dosya).`);
  const unzip = useFsAction((v: { path: string; to: string }) => api<{ count: number; path: string }>(`${base}/unzip`, { method: 'POST', body: v }), (r) => `${r.count} dosya ${r.path} dizinine açıldı.`);
  const del = useFsAction((paths: string[]) => api<{ count: number }>(`${base}/delete`, { method: 'POST', body: { paths } }), (r) => `${r.count} öğe silindi.`);
  const done = { onSuccess: () => (onClose(), onDone()) };

  if (!dialog) return null;
  switch (dialog.kind) {
    case 'mkdir':
    case 'touch':
      return (
        <NameDialog
          title={dialog.kind === 'mkdir' ? 'Yeni klasör' : 'Yeni dosya'}
          label="Ad"
          initial=""
          placeholder={dialog.kind === 'mkdir' ? 'assets' : 'index.html'}
          submit="Oluştur"
          loading={create.isPending}
          onClose={onClose}
          onSubmit={(name) => create.mutate({ name, type: dialog.kind === 'mkdir' ? 'dir' : 'file' }, done)}
        />
      );
    case 'rename': {
      const from = join(dir, dialog.entry.name);
      return (
        <NameDialog
          title="Yeniden adlandır veya taşı"
          label="Yeni yol (site köküne göre)"
          initial={from}
          hint="Başka bir klasöre taşımak için yolu değiştirin (ör. public_html/eski/dosya.txt). Hedefte aynı adda öğe varsa işlem yapılmaz."
          submit="Kaydet"
          path
          loading={rename.isPending}
          onClose={onClose}
          onSubmit={(to) => rename.mutate({ path: from, to }, done)}
        />
      );
    }
    case 'zip': {
      const first = dialog.paths[0]!.split('/').pop()!;
      return (
        <NameDialog
          title="ZIP arşivi oluştur"
          label="Arşiv adı"
          initial={dialog.paths.length === 1 ? `${first.replace(/\.[^.]+$/, '')}.zip` : 'arsiv.zip'}
          hint={`${dialog.paths.length} öğe arşivlenecek. Arşiv bu dizine kaydedilir.`}
          submit="Oluştur"
          loading={zip.isPending}
          onClose={onClose}
          onSubmit={(name) => zip.mutate({ paths: dialog.paths, to: join(dir, name) }, done)}
        />
      );
    }
    case 'unzip': {
      const target = join(dir, dialog.entry.name.replace(/\.zip$/i, ''));
      return (
        <NameDialog
          title="Arşivi aç"
          label="Hedef dizin (site köküne göre)"
          initial={target}
          hint="Dizin yoksa oluşturulur. Aynı adlı dosyaların üzerine yazılır."
          submit="Aç"
          path
          loading={unzip.isPending}
          onClose={onClose}
          onSubmit={(to) => unzip.mutate({ path: join(dir, dialog.entry.name), to }, done)}
        />
      );
    }
    case 'delete':
      return (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && onClose()}
          title={dialog.paths.length === 1 ? `${dialog.paths[0]!.split('/').pop()} silinsin mi?` : `${dialog.paths.length} öğe silinsin mi?`}
          description="Klasörler içerikleriyle birlikte kalıcı olarak silinir. Bu işlem geri alınamaz."
          confirmLabel="Kalıcı olarak sil"
          loading={del.isPending}
          onConfirm={() => del.mutate(dialog.paths, done)}
        >
          {dialog.paths.length > 1 && (
            <ul className="max-h-32 overflow-y-auto rounded-md border px-3 py-2 font-mono text-xs text-muted-foreground">
              {dialog.paths.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </ConfirmDialog>
      );
  }
}

function NameDialog({
  title,
  label,
  initial,
  placeholder,
  hint,
  submit,
  path,
  loading,
  onClose,
  onSubmit,
}: {
  title: string;
  label: string;
  initial: string;
  placeholder?: string;
  hint?: string;
  submit: string;
  path?: boolean;
  loading: boolean;
  onClose: () => void;
  onSubmit: (v: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [touched, setTouched] = useState(false);
  const error = useMemo(() => {
    const v = value.trim();
    if (!v) return 'Ad gerekli.';
    if (path) {
      if (v.split('/').some((s) => s === '..' || s === '.')) return 'Yol . veya .. içeremez.';
      if (/[\\\x00-\x1f\x7f]/.test(v)) return 'Geçersiz karakter.';
      return null;
    }
    return NAME_OK(v) ? null : 'Ad / veya kontrol karakteri içeremez.';
  }, [value, path]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            if (!error) onSubmit(value.trim().replace(/^\/+|\/+$/g, ''));
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="sr-only">{label}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-1.5">
              <Label htmlFor="fm-name">{label}</Label>
              <Input id="fm-name" autoFocus className="font-mono" value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} aria-invalid={touched && !!error} spellCheck={false} />
              {touched && error ? <FieldError message={error} /> : hint ? <FieldHint>{hint}</FieldHint> : null}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" loading={loading}>
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
