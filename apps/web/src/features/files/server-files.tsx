'use client';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Copy,
  Download,
  File,
  FileArchive,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  KeyRound,
  Link2,
  MoreHorizontal,
  Move,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  Upload,
  UserCog,
} from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { useAction } from '@/hooks/use-action';
import { api, ensureReauth, errorMessage, startDownload } from '@/lib/api';
import type { FsEntry, RootList, RootResult, TrashItem } from '@/lib/types';
import { uploadWithProgress } from '@/lib/upload';
import { cn, formatBytes, formatDateTime } from '@/lib/utils';
import { ServerFileDialog } from './server-file-dialog';

const PAGE = 200;
const SHORTCUTS = ['/', '/var/www', '/etc/nginx', '/etc', '/var/log', '/home', '/root', '/opt', '/usr'];
const join = (dir: string, name: string) => (name.startsWith('/') ? name : dir === '/' ? `/${name}` : `${dir}/${name}`);
const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const isZip = (n: string) => /\.zip$/i.test(n);
type SortKey = 'name' | 'size' | 'modTime';
type DialogState = { kind: 'mkdir' | 'touch' | 'trash' } | { kind: 'rename' | 'unzip'; path: string } | { kind: 'move' | 'copy' | 'zip' | 'delete' | 'chown'; paths: string[] } | { kind: 'chmod'; paths: string[]; octal: string } | null;

export function ServerFiles() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const dir = params.get('path') || '/';
  const go = (p: string) => router.push(`${pathname}?path=${encodeURIComponent(p)}`, { scroll: false });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1">
        {SHORTCUTS.map((s) => (
          <button key={s} type="button" onClick={() => go(s)} className={cn('rounded border px-2 py-0.5 font-mono text-xs hover:bg-muted', dir === s ? 'bg-muted text-foreground' : 'text-muted-foreground')}>
            {s}
          </button>
        ))}
      </div>
      <Browser key={dir} dir={dir} go={go} />
    </div>
  );
}

function Browser({ dir, go }: { dir: string; go: (p: string) => void }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [deep, setDeep] = useState(false);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false });
  const [hidden, setHidden] = useState(() => typeof window === 'undefined' || localStorage.getItem('fs-hidden') !== '0');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<DialogState>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [uploads, setUploads] = useState<{ name: string; pct: number }[]>([]);
  const [conflict, setConflict] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(filter.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(t);
  }, [filter]);

  const searching = deep && query.length >= 2;
  const qs = new URLSearchParams({ path: dir, offset: String(offset), limit: String(PAGE), query: deep ? '' : query, sort: sort.key, desc: sort.desc ? '1' : '0', hidden: hidden ? '1' : '0' }).toString();
  const list = useQuery({ queryKey: ['server-fs', qs], queryFn: () => api<RootList>(`/fs/list?${qs}`), placeholderData: keepPreviousData, retry: false });
  const found = useQuery({
    queryKey: ['server-fs-find', dir, query],
    queryFn: () => api<{ entries: FsEntry[]; truncated: boolean }>(`/fs/find?${new URLSearchParams({ path: dir, query })}`),
    enabled: searching,
    retry: false,
  });

  const entries = searching ? (found.data?.entries ?? []) : (list.data?.entries ?? []);
  const active = searching ? found : list;
  const writable = list.data?.writable ?? false;
  const total = list.data?.total ?? 0;
  const pathOf = (e: FsEntry) => join(dir, e.name);
  const sel = [...selected];
  const segs = dir.split('/').filter(Boolean);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['server-fs'] });
  const open = (e: FsEntry) => (e.type === 'dir' || e.targetDir ? go(pathOf(e)) : setEditing(pathOf(e)));
  const download = (paths: string[]) => startDownload(`/fs/download?${new URLSearchParams(paths.map((p) => ['path', p]))}`).catch((err) => toast.error(errorMessage(err)));
  const openDialog = (d: DialogState) => setDialog(d);

  const upload = async (files: File[], overwrite = false) => {
    if (!files.length) return;
    try {
      await ensureReauth();
    } catch (err) {
      return void toast.error(errorMessage(err));
    }
    const clash: File[] = [];
    for (const file of files) {
      setUploads((u) => [...u, { name: file.name, pct: 0 }]);
      try {
        await uploadWithProgress(`/api/v1/fs/upload?${new URLSearchParams({ dir, overwrite: overwrite ? '1' : '0' })}`, file, (pct) => setUploads((u) => u.map((x) => (x.name === file.name ? { ...x, pct } : x))));
        toast.success(`${file.name} yüklendi.`);
      } catch (err) {
        const msg = errorMessage(err);
        if (!overwrite && /aynı adda/.test(msg)) clash.push(file);
        else toast.error(`${file.name}: ${msg}`, { duration: 12_000 });
      } finally {
        setUploads((u) => u.filter((x) => x.name !== file.name));
      }
    }
    setConflict(clash);
    refresh();
    if (fileInput.current) fileInput.current.value = '';
  };

  const sortHead = (key: SortKey, label: string, className?: string) => (
    <TH className={className}>
      <button
        type="button"
        className="inline-flex items-center gap-1 hover:text-foreground"
        onClick={() => {
          setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }));
          setOffset(0);
        }}
      >
        {label}
        {sort.key === key && !searching && (sort.desc ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
      </button>
    </TH>
  );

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
          <button type="button" aria-label="Kök dizin" onClick={() => go('/')} className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-muted-foreground hover:bg-muted hover:text-foreground">
            <HardDrive className="size-3.5" />/
          </button>
          {segs.map((s, i) => (
            <span key={i} className="inline-flex items-center">
              {i > 0 && <ChevronRight className="size-3 text-muted-foreground" />}
              <button type="button" onClick={() => go(`/${segs.slice(0, i + 1).join('/')}`)} className={cn('rounded px-1.5 py-1 hover:bg-muted', i === segs.length - 1 ? 'text-foreground' : 'text-muted-foreground')}>
                {s}
              </button>
            </span>
          ))}
        </nav>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="ghost" size="sm" onClick={() => openDialog({ kind: 'mkdir' })} disabled={!writable}>
            <FolderPlus />
            Klasör
          </Button>
          <Button variant="ghost" size="sm" onClick={() => openDialog({ kind: 'touch' })} disabled={!writable}>
            <FilePlus />
            Dosya
          </Button>
          <Button variant="ghost" size="sm" onClick={() => openDialog({ kind: 'trash' })}>
            <Trash2 />
            Çöp kutusu
          </Button>
          <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()} disabled={!writable} loading={uploads.length > 0}>
            <Upload />
            Yükle
          </Button>
          <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => void upload(Array.from(e.target.files ?? []))} />
          <Button variant="ghost" size="icon-sm" aria-label="Yenile" onClick={refresh}>
            <RefreshCw className={active.isFetching ? 'animate-spin' : ''} />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-b px-3 py-1.5">
        <Search className="size-4 text-muted-foreground" />
        <Input className="h-7 min-w-40 max-w-xs flex-1 border-0 px-0 shadow-none focus-visible:ring-0" placeholder="Ada göre ara" aria-label="Dosya ara" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Checkbox checked={deep} onChange={(e) => setDeep(e.target.checked)} />
          Alt klasörlerde de ara
        </label>
        <span className="flex-1" />
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Checkbox
            checked={hidden}
            onChange={(e) => {
              setHidden(e.target.checked);
              setOffset(0);
              localStorage.setItem('fs-hidden', e.target.checked ? '1' : '0');
            }}
          />
          Gizli dosyalar{!hidden && !!list.data?.hiddenCount && ` (${list.data.hiddenCount} gizlendi)`}
        </label>
        {list.data && <span className="text-xs text-muted-foreground">Boş alan: {formatBytes(list.data.freeBytes)}</span>}
      </div>

      {uploads.map((u) => (
        <div key={u.name} className="flex items-center gap-3 border-b bg-surface-2 px-3 py-1.5 text-xs">
          <span className="w-48 truncate">{u.name}</span>
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary transition-[width]" style={{ width: `${u.pct}%` }} />
          </div>
          <span className="w-24 text-right text-muted-foreground">{u.pct < 100 ? `%${u.pct}` : 'işleniyor…'}</span>
        </div>
      ))}

      {sel.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 border-b bg-accent/40 px-3 py-1.5 text-[13px]">
          <span className="font-medium">{sel.length} öğe seçili</span>
          <span className="flex-1" />
          <Button variant="ghost" size="sm" onClick={() => void download(sel)}>
            <Download />
            İndir
          </Button>
          <Button variant="ghost" size="sm" onClick={() => openDialog({ kind: 'copy', paths: sel })}>
            <Copy />
            Kopyala
          </Button>
          <Button variant="ghost" size="sm" onClick={() => openDialog({ kind: 'move', paths: sel })}>
            <Move />
            Taşı
          </Button>
          <Button variant="ghost" size="sm" disabled={!writable} onClick={() => openDialog({ kind: 'zip', paths: sel })}>
            <FileArchive />
            ZIP
          </Button>
          <Button variant="ghost" size="sm" onClick={() => openDialog({ kind: 'chmod', paths: sel, octal: '' })}>
            <KeyRound />
            İzinler
          </Button>
          <Button variant="ghost" size="sm" onClick={() => openDialog({ kind: 'chown', paths: sel })}>
            <UserCog />
            Sahip
          </Button>
          <Button variant="ghost" size="sm" className="text-danger hover:text-danger" onClick={() => openDialog({ kind: 'delete', paths: sel })}>
            <Trash2 />
            Sil
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
            Seçimi kaldır
          </Button>
        </div>
      )}
      {list.data && !writable && <div className="border-b px-3 py-2 text-xs text-muted-foreground">Bu dizinde değişiklik yapılamaz{list.data.reason ? `: ${list.data.reason}` : '.'}</div>}
      {searching && found.data?.truncated && <div className="border-b px-3 py-2 text-xs text-warning">Arama tamamlanmadan sınıra ulaştı; daha dar bir klasörde arayın.</div>}

      {active.isError ? (
        <div className="p-4">
          <ErrorState message={errorMessage(active.error)} onRetry={() => void active.refetch()} />
          {dir !== '/' && (
            <Button variant="link" size="sm" onClick={() => go(parentOf(dir))}>
              Üst dizine dön
            </Button>
          )}
        </div>
      ) : !active.data ? (
        <div className="space-y-2 p-4">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-7 w-full" />
          ))}
        </div>
      ) : (
        <Table>
          <THead>
            <TR>
              <TH className="w-8">
                <Checkbox aria-label="Tümünü seç" checked={entries.length > 0 && entries.every((e) => selected.has(pathOf(e)))} onChange={(e) => setSelected(e.target.checked ? new Set(entries.map(pathOf)) : new Set())} />
              </TH>
              {sortHead('name', 'Ad')}
              {sortHead('size', 'Boyut', 'w-24')}
              <TH className="w-40 max-md:hidden">İzinler</TH>
              <TH className="w-40 max-md:hidden">Sahip</TH>
              {sortHead('modTime', 'Değiştirilme', 'w-40 max-lg:hidden')}
              <TH className="w-10" />
            </TR>
          </THead>
          <TBody>
            {dir !== '/' && !searching && (
              <TR>
                <TD />
                <TD colSpan={6}>
                  <button type="button" className="inline-flex items-center gap-2 text-[13px] text-muted-foreground hover:text-foreground" onClick={() => go(parentOf(dir))}>
                    <Folder className="size-4" />
                    ..
                  </button>
                </TD>
              </TR>
            )}
            {entries.map((e) => {
              const p = pathOf(e);
              const isDir = e.type === 'dir' || !!e.targetDir;
              const Icon = e.type === 'symlink' ? Link2 : isDir ? Folder : isZip(e.name) ? FileArchive : File;
              return (
                <TR key={p} className={cn(selected.has(p) && 'bg-accent/30')} onDoubleClick={() => open(e)}>
                  <TD>
                    <Checkbox
                      aria-label={`${e.name} seç`}
                      checked={selected.has(p)}
                      onChange={(ev) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (ev.target.checked) n.add(p);
                          else n.delete(p);
                          return n;
                        })
                      }
                    />
                  </TD>
                  <TD className="max-w-0">
                    <button type="button" onClick={() => open(e)} disabled={e.type === 'other'} className="inline-flex max-w-full items-center gap-2 text-left text-[13px] hover:underline disabled:no-underline" title={e.target ? `${e.name} → ${e.target}` : e.name}>
                      <Icon className={cn('size-4 shrink-0', isDir ? 'text-primary' : 'text-muted-foreground')} />
                      <span className="truncate">{e.name}</span>
                      {e.target && <span className="truncate text-xs text-muted-foreground">→ {e.target}</span>}
                    </button>
                  </TD>
                  <TD className="text-xs text-muted-foreground">{e.type === 'file' ? formatBytes(e.size) : '—'}</TD>
                  <TD className="font-mono text-xs text-muted-foreground max-md:hidden">
                    {e.mode} <span className="opacity-60">{e.octal}</span>
                  </TD>
                  <TD className="truncate text-xs text-muted-foreground max-md:hidden">
                    {e.owner}:{e.group}
                  </TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground max-lg:hidden">{formatDateTime(e.modTime)}</TD>
                  <TD>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`${e.name} işlemleri`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {e.type !== 'other' && (
                          <DropdownMenuItem onSelect={() => open(e)}>
                            {isDir ? <FolderOpen /> : <Pencil />}
                            {isDir ? 'Aç' : 'Görüntüle / düzenle'}
                          </DropdownMenuItem>
                        )}
                        {searching && (
                          <DropdownMenuItem onSelect={() => go(parentOf(p))}>
                            <FolderOpen />
                            Bulunduğu klasöre git
                          </DropdownMenuItem>
                        )}
                        {e.type !== 'other' && (
                          <DropdownMenuItem onSelect={() => void download([p])}>
                            <Download />
                            {isDir ? 'ZIP olarak indir' : 'İndir'}
                          </DropdownMenuItem>
                        )}
                        {e.type === 'file' && isZip(e.name) && (
                          <DropdownMenuItem onSelect={() => openDialog({ kind: 'unzip', path: p })}>
                            <FileArchive />
                            Arşivi aç
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onSelect={() => openDialog({ kind: 'rename', path: p })}>
                          <Pencil />
                          Yeniden adlandır
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openDialog({ kind: 'copy', paths: [p] })}>
                          <Copy />
                          Kopyala
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openDialog({ kind: 'move', paths: [p] })}>
                          <Move />
                          Taşı
                        </DropdownMenuItem>
                        {e.type !== 'symlink' && (
                          <DropdownMenuItem onSelect={() => openDialog({ kind: 'chmod', paths: [p], octal: e.octal })}>
                            <KeyRound />
                            İzinler (chmod)
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onSelect={() => openDialog({ kind: 'chown', paths: [p] })}>
                          <UserCog />
                          Sahip (chown)
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => openDialog({ kind: 'delete', paths: [p] })}>
                          <Trash2 />
                          Sil
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TD>
                </TR>
              );
            })}
            {entries.length === 0 && (
              <TR>
                <TD colSpan={7} className="py-10 text-center text-[13px] text-muted-foreground">
                  {query ? `“${query}” bulunamadı.` : 'Bu klasör boş.'}
                </TD>
              </TR>
            )}
          </TBody>
        </Table>
      )}
      {!searching && total > PAGE && (
        <div className="flex items-center justify-between border-t px-3 py-2 text-xs text-muted-foreground">
          <span>
            {offset + 1}–{Math.min(offset + PAGE, total)} / {total.toLocaleString('tr-TR')} öğe
          </span>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              Önceki
            </Button>
            <Button variant="secondary" size="sm" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>
              Sonraki
            </Button>
          </div>
        </div>
      )}
      {dialog && (
        <Dialogs
          dir={dir}
          dialog={dialog}
          onClose={(done) => {
            setDialog(null);
            if (done) setSelected(new Set());
          }}
        />
      )}
      {editing && <ServerFileDialog path={editing} onClose={() => setEditing(null)} onDownload={() => void download([editing])} />}
      <ConfirmDialog
        open={conflict.length > 0}
        onOpenChange={(o) => !o && setConflict([])}
        title={conflict.length === 1 ? `${conflict[0]!.name} zaten var` : `${conflict.length} dosya zaten var`}
        description="Üzerine yazarsanız mevcut dosyaların içeriği yüklediklerinizle değişir."
        confirmLabel="Üzerine yaz"
        onConfirm={() => {
          const files = conflict;
          setConflict([]);
          void upload(files, true);
        }}
      >
        <p className="break-words font-mono text-xs text-muted-foreground">{conflict.map((f) => f.name).join(', ')}</p>
      </ConfirmDialog>
    </Card>
  );
}

function useFs(op: string, success: string | ((r: RootResult) => string)) {
  return useAction((body: Record<string, unknown>) => api<RootResult>(`/fs/${op}`, { method: 'POST', body }), success, ['server-fs', 'server-fs-find', 'fs-trash']);
}

function Dialogs({ dir, dialog, onClose }: { dir: string; dialog: Exclude<DialogState, null>; onClose: (done?: boolean) => void }) {
  const mkdir = useFs('mkdir', 'Klasör oluşturuldu.');
  const touch = useFs('write', 'Dosya oluşturuldu.');
  const move = useFs('move', (r) => `${r.count} öğe taşındı.`);
  const copy = useFs('copy', (r) => `${r.count} öğe kopyalandı.`);
  const zip = useFs('zip', (r) => `${r.path} oluşturuldu (${r.count} dosya).`);
  const unzip = useFs('unzip', (r) => `${r.count} dosya ${r.path} dizinine açıldı.`);
  const del = useFs('delete', (r) => `${r.count} öğe silindi.`);
  const [permanent, setPermanent] = useState(false);
  const done = { onSuccess: () => onClose(true) };
  const close = () => onClose();
  switch (dialog.kind) {
    case 'mkdir':
      return <PathDialog title="Yeni klasör" label="Klasör adı" initial="" submit="Oluştur" loading={mkdir.isPending} onClose={close} onSubmit={(v) => mkdir.mutate({ path: join(dir, v) }, done)} />;
    case 'touch':
      return <PathDialog title="Yeni dosya" label="Dosya adı" initial="" submit="Oluştur" loading={touch.isPending} onClose={close} onSubmit={(v) => touch.mutate({ path: join(dir, v), content: '', create: true }, done)} />;
    case 'rename':
      return <PathDialog title="Yeniden adlandır" label="Yeni ad" initial={baseOf(dialog.path)} submit="Kaydet" loading={move.isPending} onClose={close} onSubmit={(v) => move.mutate({ paths: [dialog.path], to: join(parentOf(dialog.path), v) }, done)} />;
    case 'move':
    case 'copy': {
      const m = dialog.kind === 'move' ? move : copy;
      const label = dialog.kind === 'move' ? 'Taşı' : 'Kopyala';
      return (
        <PathDialog
          title={`${dialog.paths.length === 1 ? baseOf(dialog.paths[0]!) : `${dialog.paths.length} öğe`}: ${label.toLowerCase()}`}
          label="Hedef klasör veya tam yol"
          initial={`${dir}`}
          hint="Var olan bir klasör yazarsanız içine, var olmayan bir yol yazarsanız o adla yerleştirilir. Hedefte aynı adda öğe varsa işlem yapılmaz."
          submit={label}
          absolute
          loading={m.isPending}
          onClose={close}
          onSubmit={(to) => m.mutate({ paths: dialog.paths, to }, done)}
        />
      );
    }
    case 'zip':
      return (
        <PathDialog
          title="ZIP arşivi oluştur"
          label="Arşiv adı"
          initial={dialog.paths.length === 1 ? `${baseOf(dialog.paths[0]!)}.zip` : 'arsiv.zip'}
          hint={`${dialog.paths.length} öğe arşivlenir ve bu klasöre kaydedilir.`}
          submit="Oluştur"
          loading={zip.isPending}
          onClose={close}
          onSubmit={(v) => zip.mutate({ paths: dialog.paths, to: join(dir, v) }, done)}
        />
      );
    case 'unzip':
      return (
        <PathDialog
          title="Arşivi aç"
          label="Hedef klasör"
          initial={dialog.path.replace(/\.zip$/i, '')}
          hint="Klasör yoksa oluşturulur."
          submit="Aç"
          absolute
          loading={unzip.isPending}
          onClose={close}
          onSubmit={(to) => unzip.mutate({ path: dialog.path, to }, done)}
        />
      );
    case 'delete':
      return (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && close()}
          title={dialog.paths.length === 1 ? `${baseOf(dialog.paths[0]!)} silinsin mi?` : `${dialog.paths.length} öğe silinsin mi?`}
          description={permanent ? 'Klasörler içerikleriyle birlikte kalıcı olarak silinir. Bu işlem geri alınamaz.' : 'Öğeler çöp kutusuna taşınır; oradan geri alabilirsiniz.'}
          confirmLabel={permanent ? 'Kalıcı olarak sil' : 'Çöp kutusuna taşı'}
          confirmText={permanent ? (dialog.paths.length === 1 ? baseOf(dialog.paths[0]!) : 'KALICI SİL') : undefined}
          loading={del.isPending}
          onConfirm={() => del.mutate({ paths: dialog.paths, permanent }, done)}
        >
          <ul className="max-h-32 overflow-y-auto break-all rounded-md border px-3 py-2 font-mono text-xs text-muted-foreground">
            {dialog.paths.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={permanent} onChange={(e) => setPermanent(e.target.checked)} />
            Çöp kutusuna taşımadan kalıcı olarak sil
          </label>
        </ConfirmDialog>
      );
    case 'chmod':
      return <ChmodDialog paths={dialog.paths} octal={dialog.octal} onClose={onClose} />;
    case 'chown':
      return <ChownDialog paths={dialog.paths} onClose={onClose} />;
    case 'trash':
      return <TrashDialog onClose={close} />;
  }
}

function PathDialog({ title, label, initial, hint, submit, absolute, loading, onClose, onSubmit }: { title: string; label: string; initial: string; hint?: string; submit: string; absolute?: boolean; loading: boolean; onClose: () => void; onSubmit: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  const v = value.trim();
  const ok = absolute ? v.startsWith('/') && !v.split('/').includes('..') : !!v && !v.includes('/') && v !== '.' && v !== '..';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (ok) onSubmit(v);
          }}
        >
          <DialogHeader>
            <DialogTitle className="break-all">{title}</DialogTitle>
            <DialogDescription className="sr-only">{label}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-1.5">
              <Label htmlFor="sf-path">{label}</Label>
              <Input id="sf-path" autoFocus className="font-mono" value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} autoComplete="off" />
              <FieldHint>{hint ?? (absolute ? '/ ile başlayan tam yol.' : 'Ad “/” içeremez.')}</FieldHint>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" disabled={!ok} loading={loading}>
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ChmodDialog({ paths, octal, onClose }: { paths: string[]; octal: string; onClose: (done?: boolean) => void }) {
  const [mode, setMode] = useState(octal.replace(/^0(?=\d{3}$)/, '') || '644');
  const [recursive, setRecursive] = useState(false);
  const run = useFs('chmod', (r) => `${r.count} öğenin izinleri değiştirildi.`);
  const valid = /^[0-7]{3,4}$/.test(mode);
  const special = mode.length === 4 ? mode[0]! : '';
  const digits = valid ? mode.slice(-3).split('').map(Number) : [0, 0, 0];
  const toggle = (who: number, bit: number) => setMode(special + digits.map((d, i) => (i === who ? d ^ bit : d)).join(''));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) run.mutate({ paths, mode, recursive }, { onSuccess: () => onClose(true) });
          }}
        >
          <DialogHeader>
            <DialogTitle>İzinleri değiştir</DialogTitle>
            <DialogDescription className="break-all">{paths.length === 1 ? paths[0] : `${paths.length} öğe`}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="grid grid-cols-[1fr_4rem_4rem_4rem] items-center gap-y-2 text-[13px]">
              <span />
              {['Okuma', 'Yazma', 'Çalıştırma'].map((h) => (
                <span key={h} className="text-center text-xs text-muted-foreground">
                  {h}
                </span>
              ))}
              {['Sahip', 'Grup', 'Diğer'].map((w, i) => (
                <div key={w} className="contents">
                  <span>{w}</span>
                  {[4, 2, 1].map((bit) => (
                    <span key={bit} className="text-center">
                      <Checkbox aria-label={`${w} ${bit}`} checked={(digits[i]! & bit) !== 0} disabled={!valid} onChange={() => toggle(i, bit)} />
                    </span>
                  ))}
                </div>
              ))}
            </div>
            <div className="flex items-center gap-3">
              <Label htmlFor="sf-mode">Sayısal</Label>
              <Input id="sf-mode" className="w-24 font-mono" maxLength={4} value={mode} onChange={(e) => setMode(e.target.value)} aria-invalid={!valid} />
              {mode.slice(-1) !== '' && valid && (digits[2]! & 2) !== 0 && <Badge tone="warning">Herkes yazabilir</Badge>}
            </div>
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
              Klasörlerin içindekilere de uygula
            </label>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onClose()}>
              Vazgeç
            </Button>
            <Button type="submit" disabled={!valid} loading={run.isPending}>
              Uygula
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ChownDialog({ paths, onClose }: { paths: string[]; onClose: (done?: boolean) => void }) {
  const accounts = useQuery({ queryKey: ['fs-accounts'], queryFn: () => api<{ users: string[]; groups: string[] }>('/fs/accounts') });
  const [owner, setOwner] = useState('');
  const [group, setGroup] = useState('');
  const [recursive, setRecursive] = useState(false);
  const run = useFs('chown', (r) => `${r.count} öğenin sahibi değiştirildi.`);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run.mutate({ paths, owner: owner.trim() || undefined, group: group.trim() || undefined, recursive }, { onSuccess: () => onClose(true) });
          }}
        >
          <DialogHeader>
            <DialogTitle>Sahibi değiştir</DialogTitle>
            <DialogDescription className="break-all">{paths.length === 1 ? paths[0] : `${paths.length} öğe`}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="sf-owner">Kullanıcı</Label>
                <Input id="sf-owner" list="sf-users" className="font-mono" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="değişmesin" autoComplete="off" />
                <datalist id="sf-users">{accounts.data?.users.map((u) => <option key={u} value={u} />)}</datalist>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sf-group">Grup</Label>
                <Input id="sf-group" list="sf-groups" className="font-mono" value={group} onChange={(e) => setGroup(e.target.value)} placeholder="değişmesin" autoComplete="off" />
                <datalist id="sf-groups">{accounts.data?.groups.map((u) => <option key={u} value={u} />)}</datalist>
              </div>
            </div>
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={recursive} onChange={(e) => setRecursive(e.target.checked)} />
              Klasörlerin içindekilere de uygula
            </label>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onClose()}>
              Vazgeç
            </Button>
            <Button type="submit" disabled={!owner.trim() && !group.trim()} loading={run.isPending}>
              Uygula
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TrashDialog({ onClose }: { onClose: () => void }) {
  const q = useQuery({ queryKey: ['fs-trash'], queryFn: () => api<{ items: TrashItem[] }>('/fs/trash').then((r) => r.items) });
  const restore = useFs('trash/restore', (r) => `${r.path ?? 'Öğe'} geri alındı.`);
  const purge = useFs('trash/purge', (r) => `${r.count} öğe kalıcı olarak silindi.`);
  const [confirm, setConfirm] = useState<string[] | null>(null);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Çöp kutusu</DialogTitle>
          <DialogDescription>Dosya yöneticisinden silinen öğeler. Kalıcı olarak silinene kadar diskte yer kaplar.</DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[60vh] overflow-y-auto">
          {q.isError && <ErrorState message={errorMessage(q.error)} />}
          {q.isPending && <Skeleton className="h-32 w-full" />}
          {q.data?.length === 0 && <EmptyState icon={Trash2} title="Çöp kutusu boş" />}
          {!!q.data?.length && (
            <ul className="divide-y rounded-md border">
              {q.data.map((t) => (
                <li key={t.id} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-xs" title={t.path}>
                      {t.path}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {formatDateTime(t.deletedAt)}
                      {t.type === 'file' && ` · ${formatBytes(t.size)}`}
                    </div>
                  </div>
                  <Button variant="secondary" size="sm" loading={restore.isPending && restore.variables?.id === t.id} onClick={() => restore.mutate({ id: t.id })}>
                    <Undo2 />
                    Geri al
                  </Button>
                  <Button variant="ghost" size="icon-sm" aria-label="Kalıcı olarak sil" onClick={() => setConfirm([t.id])}>
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
        <DialogFooter>
          {!!q.data?.length && (
            <Button variant="danger-outline" onClick={() => setConfirm(q.data.slice(0, 1000).map((t) => t.id))}>
              Çöpü boşalt
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Kapat
          </Button>
        </DialogFooter>
      </DialogContent>
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`${confirm?.length ?? 0} öğe kalıcı olarak silinsin mi?`}
        description="Bu işlem geri alınamaz."
        confirmLabel="Kalıcı olarak sil"
        loading={purge.isPending}
        onConfirm={() => confirm && purge.mutate({ ids: confirm }, { onSuccess: () => setConfirm(null) })}
      />
    </Dialog>
  );
}
