'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore, Database, Download, KeyRound, MoreHorizontal, Pencil, Plus, RefreshCw, ShieldCheck, Trash2, Upload, UserPlus, Users, X } from 'lucide-react';
import Link from 'next/link';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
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
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox, Select } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, ensureReauth, errorMessage } from '@/lib/api';
import type { DbEngine, DbEngineName } from '@/lib/types';
import { uploadWithProgress } from '@/lib/upload';
import { CopyButton } from '../hosting/copy-button';
import { formatBytes } from '../websites/labels';

type Level = 'ALL' | 'READ' | 'CUSTOM';
interface Grant {
  user: string;
  host: string;
  database: string;
  level: Level;
  privileges: string[];
}
interface DbItem {
  name: string;
  sizeBytes: number;
  /** -1: bilinmiyor */
  tables: number;
  protected: boolean;
  charset: string;
  collation: string;
  owner?: string;
  createdAt: string | null;
  grants: Grant[];
}
interface UserItem {
  user: string;
  host: string;
  protected: boolean;
  superuser: boolean;
  locked: boolean;
  grants: Grant[];
}
interface Overview {
  engine: DbEngineName;
  flavor: string;
  version: string;
  port: number;
  socket: string;
  listen: string;
  databases: DbItem[];
  users: UserItem[];
}

const ENGINE_LABEL: Record<DbEngineName, string> = { mysql: 'MySQL / MariaDB', postgres: 'PostgreSQL' };
const dbUrl = (name: string, suffix = '') => `/databases/${encodeURIComponent(name)}${suffix}`;
const who = (u: { user: string; host: string }) => (u.host ? `${u.user}@${u.host}` : u.user);
const EngineContext = createContext<DbEngineName>('mysql');
const useEngine = () => useContext(EngineContext);

const LEVEL_LABEL: Record<Level, string> = { ALL: 'Tam yetki', READ: 'Salt okunur', CUSTOM: 'Özel' };
const NAME_RE = /^[A-Za-z0-9_]{1,64}$/;
const USER_RE = /^[A-Za-z0-9_]{1,32}$/;
const PASS_RE = /^[\x21-\x7e]{8,128}$/;

/** Güçlü rastgele parola (veritabanı ve kabuk için güvenli karakterler). */
function generatePassword(len = 20): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_.!#%+=';
  const buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

function useOverview(engine: DbEngineName) {
  return useQuery({ queryKey: ['databases', engine], queryFn: () => api<Overview>(`/databases?engine=${engine}`) });
}

function useDbAction<V, R = unknown>(fn: (v: V) => Promise<R>, success: string | ((r: R, v: V) => string)) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, v) => {
      toast.success(typeof success === 'function' ? success(r, v) : success);
      void qc.invalidateQueries({ queryKey: ['databases'] });
      void qc.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (err) => toast.error(errorMessage(err), { duration: 10_000 }),
  });
}

export function DatabasesView() {
  const engines = useQuery({ queryKey: ['db-engines'], queryFn: () => api<{ items: DbEngine[] }>('/databases/engines').then((r) => r.items) });
  const installed = (engines.data ?? []).filter((e) => e.installed);
  const [picked, setPicked] = useState<DbEngineName | null>(null);
  const current = installed.find((e) => e.engine === picked) ?? installed.find((e) => e.running) ?? installed[0];
  return (
    <PageContainer className="space-y-4">
      {engines.isError && <ErrorState message={errorMessage(engines.error)} onRetry={() => void engines.refetch()} />}
      {engines.isPending && <Skeleton className="h-72 w-full" />}
      {engines.data && !current && (
        <Card>
          <EmptyState icon={Database} title="Veritabanı servisi bulunamadı" description="Sunucuda MySQL, MariaDB veya PostgreSQL kurulu değil." />
        </Card>
      )}
      {current && (
        <EngineContext.Provider value={current.engine}>
          {installed.length > 1 && (
            <div className="flex w-fit rounded-md border p-0.5 text-xs">
              {installed.map((e) => (
                <button
                  key={e.engine}
                  type="button"
                  onClick={() => setPicked(e.engine)}
                  className={`rounded px-2.5 py-1 transition-colors ${e.engine === current.engine ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {ENGINE_LABEL[e.engine]}
                </button>
              ))}
            </div>
          )}
          {current.running ? (
            <EngineView key={current.engine} />
          ) : (
            <Card>
              <EmptyState
                icon={Database}
                title={`${ENGINE_LABEL[current.engine]} çalışmıyor`}
                description={current.error ?? `${current.service} servisi durmuş. Servisler sayfasından başlatın.`}
                action={
                  <Button variant="secondary" asChild>
                    <Link href="/services">Servislere git</Link>
                  </Button>
                }
              />
            </Card>
          )}
        </EngineContext.Provider>
      )}
    </PageContainer>
  );
}

function EngineView() {
  const engine = useEngine();
  const q = useOverview(engine);
  const [tab, setTab] = useState('databases');
  const [createDb, setCreateDb] = useState(false);
  const [createUser, setCreateUser] = useState(false);
  return (
    <>
      <PageHeader
        title="Veritabanları"
        description={q.data ? `${q.data.flavor} ${q.data.version}. Sunucudaki tüm veritabanları ve kullanıcılar doğrudan veritabanı sunucusundan okunur.` : ENGINE_LABEL[engine]}
        actions={
          <>
            <Button variant="ghost" size="icon" aria-label="Yenile" onClick={() => void q.refetch()}>
              <RefreshCw className={q.isFetching ? 'animate-spin' : ''} />
            </Button>
            <Button variant="secondary" onClick={() => setCreateUser(true)}>
              <UserPlus />
              Kullanıcı ekle
            </Button>
            <Button onClick={() => setCreateDb(true)}>
              <Plus />
              Veritabanı oluştur
            </Button>
          </>
        }
      />
      {q.isError && <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />}
      {q.isPending && <Skeleton className="h-72 w-full" />}
      {q.data && (
        <>
          <Connection data={q.data} />
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="databases">Veritabanları ({q.data.databases.filter((d) => !d.protected).length})</TabsTrigger>
              <TabsTrigger value="users">Kullanıcılar ({q.data.users.filter((u) => !u.protected).length})</TabsTrigger>
            </TabsList>
            <TabsContent value="databases">
              <DatabasesTable data={q.data} onCreate={() => setCreateDb(true)} />
            </TabsContent>
            <TabsContent value="users">
              <UsersTable data={q.data} onCreate={() => setCreateUser(true)} />
            </TabsContent>
          </Tabs>
          <CreateDatabaseDialog open={createDb} onOpenChange={setCreateDb} port={q.data.port} />
        </>
      )}
      <CreateUserDialog open={createUser} onOpenChange={setCreateUser} />
    </>
  );
}

function Connection({ data }: { data: Overview }) {
  const local = /^(127\.|localhost|::1|$)/.test(data.listen);
  const rows: [string, string][] = [
    ['Sunucu', 'localhost'],
    ['Port', String(data.port)],
    ['Soket', data.socket],
  ];
  return (
    <Card>
      <dl className="flex flex-wrap items-center gap-x-8 gap-y-2 px-4 py-3 text-[13px]">
        {rows
          .filter(([, v]) => v && v !== '0')
          .map(([k, v]) => (
            <div key={k} className="flex items-center gap-1.5">
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="flex items-center gap-0.5 font-mono text-xs">
                {v}
                <CopyButton value={v} label={`${k} kopyala`} />
              </dd>
            </div>
          ))}
        <div className="flex items-center gap-1.5">
          <dt className="text-xs text-muted-foreground">Dinlenen adres</dt>
          <dd className="flex items-center gap-1.5 font-mono text-xs">
            {data.listen || 'yalnızca soket'}
            {!local && <Badge tone="warning">Dış bağlantıya açık</Badge>}
          </dd>
        </div>
      </dl>
    </Card>
  );
}

function DatabasesTable({ data, onCreate }: { data: Overview; onCreate: () => void }) {
  const [showSystem, setShowSystem] = useState(false);
  const [drop, setDrop] = useState<DbItem | null>(null);
  const [grantFor, setGrantFor] = useState<DbItem | null>(null);
  const [importFor, setImportFor] = useState<DbItem | null>(null);
  const [editFor, setEditFor] = useState<DbItem | null>(null);
  const engine = useEngine();
  const remove = useDbAction((name: string) => api(dbUrl(name, `?engine=${engine}`), { method: 'DELETE' }), (_r, n) => `${n} silindi. Son hâli Yedekler sayfasında duruyor.`);
  const revoke = useDbAction((g: Grant) => api('/databases/grants/revoke', { method: 'POST', body: { engine, username: g.user, host: g.host, database: g.database } }), 'Yetki kaldırıldı.');
  const items = data.databases.filter((d) => showSystem || !d.protected);

  if (!data.databases.some((d) => !d.protected) && !showSystem) {
    return (
      <Card>
        <EmptyState
          icon={Database}
          title="Henüz veritabanı yok"
          description="Uygulamanız için bir veritabanı ve ona tam yetkili bir kullanıcı oluşturun."
          action={
            <Button onClick={onCreate}>
              <Plus />
              Veritabanı oluştur
            </Button>
          }
        />
      </Card>
    );
  }
  return (
    <Card className="overflow-hidden">
      <Table>
        <THead>
          <TR>
            <TH>Veritabanı</TH>
            <TH className="text-right">Boyut</TH>
            <TH className="text-right">Tablo</TH>
            <TH>Kullanıcılar</TH>
            <TH>{engine === 'postgres' ? 'Sahip' : 'Karakter seti'}</TH>
            <TH className="w-10" />
          </TR>
        </THead>
        <TBody>
          {items.map((d) => (
            <TR key={d.name}>
              <TD>
                <span className="inline-flex items-center gap-2 font-mono text-[13px]">
                  <Database className="size-3.5 text-muted-foreground" />
                  {d.name}
                </span>
                {d.protected && <Badge className="ml-2">Sistem</Badge>}
              </TD>
              <TD className="text-right text-[13px] text-muted-foreground">{formatBytes(d.sizeBytes)}</TD>
              <TD className="text-right text-[13px] text-muted-foreground">{d.tables < 0 ? '—' : d.tables}</TD>
              <TD>
                <div className="flex flex-wrap gap-1">
                  {d.grants.length === 0 && <span className="text-xs text-muted-foreground">—</span>}
                  {d.grants.map((g) => (
                    <span key={`${g.user}@${g.host}`} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]" title={g.privileges.join(', ')}>
                      <span className="font-mono">{g.user}</span>
                      <span className="text-muted-foreground">
                        {LEVEL_LABEL[g.level]}
                        {g.database === '*' && ' (genel)'}
                      </span>
                      {!d.protected && g.database !== '*' && g.user !== d.owner && (
                        <button type="button" aria-label={`${g.user} yetkisini kaldır`} className="text-muted-foreground hover:text-danger" onClick={() => revoke.mutate(g)}>
                          <X className="size-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </TD>
              <TD className="whitespace-nowrap font-mono text-xs text-muted-foreground">{engine === 'postgres' ? d.owner : d.collation}</TD>
              <TD>
                {!d.protected && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`${d.name} işlemleri`}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setGrantFor(d)}>
                        <ShieldCheck />
                        Kullanıcıya yetki ver
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setEditFor(d)}>
                        <Pencil />
                        Düzenle
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <Link href={`/backups?new=${encodeURIComponent(`database:${engine}:${d.name}`)}`}>
                          <ArchiveRestore />
                          Yedek al
                        </Link>
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <a href={`/api/v1${dbUrl(d.name, `/export?engine=${engine}`)}`}>
                          <Download />
                          SQL olarak dışa aktar
                        </a>
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setImportFor(d)}>
                        <Upload />
                        SQL dosyası içe aktar
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setDrop(d)}>
                        <Trash2 />
                        Sil
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <label className="flex items-center gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
        <Checkbox checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
        Sistem ve panel veritabanlarını göster (salt okunur)
      </label>
      <ConfirmDialog
        open={!!drop}
        onOpenChange={(o) => !o && setDrop(null)}
        title={`${drop?.name} silinsin mi?`}
        description="Veritabanı ve içindeki tüm tablolar silinir. Önce tam yedeği otomatik alınır; yedek alınamazsa silme yapılmaz."
        confirmLabel="Kalıcı olarak sil"
        confirmText={drop?.name}
        loading={remove.isPending}
        onConfirm={() => drop && remove.mutate(drop.name, { onSuccess: () => setDrop(null) })}
      />
      {grantFor && <GrantDialog db={grantFor} users={data.users.filter((u) => !u.protected)} onClose={() => setGrantFor(null)} />}
      {editFor && <EditDatabaseDialog db={editFor} users={data.users} onClose={() => setEditFor(null)} />}
      {importFor && <ImportDialog db={importFor} onClose={() => setImportFor(null)} />}
    </Card>
  );
}

function UsersTable({ data, onCreate }: { data: Overview; onCreate: () => void }) {
  const [drop, setDrop] = useState<UserItem | null>(null);
  const [pwFor, setPwFor] = useState<UserItem | null>(null);
  const [grantFor, setGrantFor] = useState<UserItem | null>(null);
  const engine = useEngine();
  const remove = useDbAction((u: UserItem) => api('/databases/users/delete', { method: 'POST', body: { engine, username: u.user, host: u.host } }), (_r, u) => `${u.user} silindi.`);
  const revoke = useDbAction((g: Grant) => api('/databases/grants/revoke', { method: 'POST', body: { engine, username: g.user, host: g.host, database: g.database } }), 'Yetki kaldırıldı.');
  const items = data.users.filter((u) => !u.protected);
  if (items.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={Users}
          title="Henüz veritabanı kullanıcısı yok"
          description="Uygulamalarınızın bağlanacağı kullanıcıları oluşturun ve veritabanlarına yetki verin."
          action={
            <Button onClick={onCreate}>
              <UserPlus />
              Kullanıcı ekle
            </Button>
          }
        />
      </Card>
    );
  }
  return (
    <Card className="overflow-hidden">
      <Table>
        <THead>
          <TR>
            <TH>Kullanıcı</TH>
            <TH>Bağlantı adresi</TH>
            <TH>Yetkili veritabanları</TH>
            <TH className="w-10" />
          </TR>
        </THead>
        <TBody>
          {items.map((u) => (
            <TR key={`${u.user}@${u.host}`}>
              <TD>
                <span className="font-mono text-[13px]">{u.user}</span>
                {u.superuser && (
                  <Badge tone="info" className="ml-2">
                    Yönetici
                  </Badge>
                )}
                {u.locked && <Badge className="ml-2">{engine === 'postgres' ? 'Giriş kapalı' : 'Kilitli'}</Badge>}
              </TD>
              <TD className="font-mono text-xs text-muted-foreground">{u.host || '—'}</TD>
              <TD>
                <div className="flex flex-wrap gap-1">
                  {u.grants.length === 0 && <span className="text-xs text-muted-foreground">{u.superuser ? 'Tümü' : 'Yetki yok'}</span>}
                  {u.grants.map((g) => (
                    <span key={g.database} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]" title={g.privileges.join(', ')}>
                      <span className="font-mono">{g.database === '*' ? 'Tüm veritabanları' : g.database}</span>
                      <span className="text-muted-foreground">{LEVEL_LABEL[g.level]}</span>
                      {g.database !== '*' && data.databases.some((d) => d.name === g.database && !d.protected && d.owner !== u.user) && (
                        <button type="button" aria-label={`${g.database} yetkisini kaldır`} className="text-muted-foreground hover:text-danger" onClick={() => revoke.mutate(g)}>
                          <X className="size-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </TD>
              <TD>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={`${u.user} işlemleri`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setGrantFor(u)}>
                      <ShieldCheck />
                      Veritabanı yetkisi ver
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setPwFor(u)}>
                      <KeyRound />
                      Parola değiştir
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setDrop(u)}>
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
      <ConfirmDialog
        open={!!drop}
        onOpenChange={(o) => !o && setDrop(null)}
        title={`${drop ? who(drop) : ''} kullanıcısı silinsin mi?`}
        confirmText={drop?.user}
        description="Bu kullanıcıyla bağlanan uygulamalar veritabanına erişemez. Veritabanları silinmez. Bu işlem için parolanız istenebilir."
        confirmLabel="Kullanıcıyı sil"
        loading={remove.isPending}
        onConfirm={() => drop && remove.mutate(drop, { onSuccess: () => setDrop(null) })}
      />
      {pwFor && <PasswordDialog user={pwFor} onClose={() => setPwFor(null)} />}
      {grantFor && <GrantDialog user={grantFor} databases={data.databases.filter((d) => !d.protected)} users={[grantFor]} onClose={() => setGrantFor(null)} />}
    </Card>
  );
}

function PasswordField({ id, value, onChange, error }: { id: string; value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Parola</Label>
      <div className="flex gap-2">
        <Input id={id} className="font-mono" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" spellCheck={false} aria-invalid={!!error} />
        <CopyButton value={value} />
        <Button type="button" variant="secondary" size="sm" className="h-8" onClick={() => onChange(generatePassword())}>
          Üret
        </Button>
      </div>
      {error ? <FieldError message={error} /> : <FieldHint>En az 8 karakter; boşluk ve Türkçe karakter olmadan. Parola panelde saklanmaz, şimdi kopyalayın.</FieldHint>}
    </div>
  );
}

function CreateDatabaseDialog({ open, onOpenChange, port }: { open: boolean; onOpenChange: (o: boolean) => void; port: number }) {
  const engine = useEngine();
  const scheme = engine === 'postgres' ? 'postgresql' : 'mysql';
  const [name, setName] = useState('');
  const [charset, setCharset] = useState('utf8mb4');
  const [withUser, setWithUser] = useState(true);
  const [username, setUsername] = useState('');
  const [userTouched, setUserTouched] = useState(false);
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [created, setCreated] = useState<{ name: string; user?: string; password?: string } | null>(null);
  useEffect(() => {
    if (open) {
      setName('');
      setUsername('');
      setUserTouched(false);
      setPassword(generatePassword());
      setSubmitted(false);
      setCreated(null);
      setWithUser(true);
      setCharset('utf8mb4');
    }
  }, [open]);
  const create = useDbAction((body: Record<string, unknown>) => api('/databases', { method: 'POST', body }), (_r, b) => `${String(b.name)} oluşturuldu.`);
  const errors = {
    name: NAME_RE.test(name) ? undefined : 'Yalnızca harf, rakam ve _ (en fazla 64 karakter).',
    username: !withUser || USER_RE.test(username) ? undefined : 'Yalnızca harf, rakam ve _ (en fazla 32 karakter).',
    password: !withUser || PASS_RE.test(password) ? undefined : 'En az 8 karakter; boşluk ve Türkçe karakter olmadan.',
  };
  const valid = !errors.name && !errors.username && !errors.password;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle>Veritabanı hazır</DialogTitle>
              <DialogDescription>Bağlantı bilgilerini uygulamanızın ortam değişkenlerine ekleyin. Parola bir daha gösterilmeyecek.</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <dl className="space-y-2 rounded-md border p-3 text-[13px]">
                {[
                  ['Sunucu', 'localhost'],
                  ['Port', String(port)],
                  ['Veritabanı', created.name],
                  ...(created.user ? [['Kullanıcı', created.user], ['Parola', created.password!]] : []),
                ].map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-3">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="flex items-center gap-1 font-mono text-xs">
                      {v}
                      <CopyButton value={v!} />
                    </dd>
                  </div>
                ))}
              </dl>
              {created.user && (
                <div className="space-y-1">
                  <Label>Bağlantı adresi</Label>
                  <div className="flex items-center gap-1 rounded-md border bg-surface-2 px-2 py-1.5 font-mono text-xs">
                    <span className="truncate">{`${scheme}://${created.user}:${encodeURIComponent(created.password!)}@localhost:${port}/${created.name}`}</span>
                    <CopyButton value={`${scheme}://${created.user}:${encodeURIComponent(created.password!)}@localhost:${port}/${created.name}`} />
                  </div>
                </div>
              )}
            </DialogBody>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Tamam</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setSubmitted(true);
              if (!valid) return;
              const body: Record<string, unknown> = engine === 'postgres' ? { engine, name } : { engine, name, charset };
              if (withUser) body.user = { username, host: 'localhost', password };
              create.mutate(body, { onSuccess: () => setCreated({ name, user: withUser ? username : undefined, password: withUser ? password : undefined }) });
            }}
          >
            <DialogHeader>
              <DialogTitle>Veritabanı oluştur</DialogTitle>
              <DialogDescription>İsterseniz bu veritabanına tam yetkili bir kullanıcı da oluşturulur.</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
                <div className="space-y-1.5">
                  <Label htmlFor="db-name">Veritabanı adı</Label>
                  <Input
                    id="db-name"
                    autoFocus
                    className="font-mono"
                    placeholder="blog_db"
                    value={name}
                    aria-invalid={submitted && !!errors.name}
                    onChange={(e) => {
                      setName(e.target.value);
                      if (!userTouched) setUsername(e.target.value.replace(/_db$/, '').slice(0, 32));
                    }}
                  />
                  {submitted && <FieldError message={errors.name} />}
                </div>
                {engine === 'mysql' && (
                  <div className="space-y-1.5">
                    <Label htmlFor="db-charset">Karakter seti</Label>
                    <Select id="db-charset" value={charset} onChange={(e) => setCharset(e.target.value)}>
                      <option value="utf8mb4">utf8mb4 (önerilen)</option>
                      <option value="utf8mb3">utf8mb3</option>
                      <option value="latin1">latin1</option>
                    </Select>
                  </div>
                )}
              </div>
              <label className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={withUser} onChange={(e) => setWithUser(e.target.checked)} />
                Tam yetkili kullanıcı da oluştur
              </label>
              {withUser && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="db-user">Kullanıcı adı</Label>
                    <Input
                      id="db-user"
                      className="font-mono"
                      value={username}
                      aria-invalid={submitted && !!errors.username}
                      onChange={(e) => {
                        setUserTouched(true);
                        setUsername(e.target.value);
                      }}
                    />
                    {submitted && <FieldError message={errors.username} />}
                  </div>
                  <PasswordField id="db-pass" value={password} onChange={setPassword} error={submitted ? errors.password : undefined} />
                </>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                Vazgeç
              </Button>
              <Button type="submit" loading={create.isPending}>
                Oluştur
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const engine = useEngine();
  const [username, setUsername] = useState('');
  const [host, setHost] = useState('localhost');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  useEffect(() => {
    if (open) {
      setUsername('');
      setHost('localhost');
      setPassword(generatePassword());
      setSubmitted(false);
    }
  }, [open]);
  const create = useDbAction((body: Record<string, unknown>) => api('/databases/users', { method: 'POST', body }), (_r, b) => `${String(b.username)} oluşturuldu.`);
  const errors = {
    username: USER_RE.test(username) ? undefined : 'Yalnızca harf, rakam ve _ (en fazla 32 karakter).',
    password: PASS_RE.test(password) ? undefined : 'En az 8 karakter; boşluk ve Türkçe karakter olmadan.',
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(true);
            if (errors.username || errors.password) return;
            create.mutate({ engine, username, host: engine === 'postgres' ? '' : host, password }, { onSuccess: () => onOpenChange(false) });
          }}
        >
          <DialogHeader>
            <DialogTitle>Veritabanı kullanıcısı ekle</DialogTitle>
            <DialogDescription>Oluşturduktan sonra Veritabanları sekmesinden yetki verin.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-1.5">
              <Label htmlFor="u-name">Kullanıcı adı</Label>
              <Input id="u-name" autoFocus className="font-mono" value={username} onChange={(e) => setUsername(e.target.value)} aria-invalid={submitted && !!errors.username} />
              {submitted && <FieldError message={errors.username} />}
            </div>
            {engine === 'mysql' && (
              <div className="space-y-1.5">
                <Label htmlFor="u-host">Bağlantı adresi</Label>
                <Select id="u-host" value={host} onChange={(e) => setHost(e.target.value)}>
                  <option value="localhost">localhost (yalnızca bu sunucu, önerilen)</option>
                  <option value="127.0.0.1">127.0.0.1 (TCP ile yerel)</option>
                  <option value="%">% (her yerden; veritabanı dışarı açıksa riskli)</option>
                </Select>
              </div>
            )}
            <PasswordField id="u-pass" value={password} onChange={setPassword} error={submitted ? errors.password : undefined} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Vazgeç
            </Button>
            <Button type="submit" loading={create.isPending}>
              Oluştur
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PasswordDialog({ user, onClose }: { user: UserItem; onClose: () => void }) {
  const engine = useEngine();
  const [password, setPassword] = useState(() => generatePassword());
  const [submitted, setSubmitted] = useState(false);
  const save = useDbAction((pw: string) => api('/databases/users/password', { method: 'POST', body: { engine, username: user.user, host: user.host, password: pw } }), 'Parola değiştirildi. Uygulama ayarlarını güncellemeyi unutmayın.');
  const error = PASS_RE.test(password) ? undefined : 'En az 8 karakter; boşluk ve Türkçe karakter olmadan.';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(true);
            if (!error) save.mutate(password, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="font-mono">{user.user}</span> parolasını değiştir
            </DialogTitle>
            <DialogDescription>Bu kullanıcıyla bağlanan uygulamaların yapılandırmasını da güncellemeniz gerekir.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <PasswordField id="pw" value={password} onChange={setPassword} error={submitted ? error : undefined} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" loading={save.isPending}>
              Değiştir
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GrantDialog({ db, user, databases, users, onClose }: { db?: DbItem; user?: UserItem; databases?: DbItem[]; users: UserItem[]; onClose: () => void }) {
  const [target, setTarget] = useState(db?.name ?? databases?.[0]?.name ?? '');
  const engine = useEngine();
  const [index, setIndex] = useState(0);
  const account = users[index];
  const [level, setLevel] = useState<'ALL' | 'READ'>('ALL');
  const grant = useDbAction((b: Record<string, unknown>) => api('/databases/grants', { method: 'POST', body: b }), 'Yetki verildi.');
  const empty = db ? users.length === 0 : (databases ?? []).length === 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!target || !account) return;
            grant.mutate({ engine, username: account.user, host: account.host, database: target, level }, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>Veritabanı yetkisi ver</DialogTitle>
            <DialogDescription>Kullanıcının bu veritabanındaki mevcut yetkileri seçilen düzeyle değiştirilir.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {empty ? (
              <p className="text-[13px] text-muted-foreground">{db ? 'Önce bir kullanıcı oluşturun.' : 'Önce bir veritabanı oluşturun.'}</p>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="g-db">Veritabanı</Label>
                  <Select id="g-db" value={target} onChange={(e) => setTarget(e.target.value)} disabled={!!db}>
                    {(db ? [db] : (databases ?? [])).map((d) => (
                      <option key={d.name} value={d.name}>
                        {d.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="g-user">Kullanıcı</Label>
                  <Select id="g-user" value={index} onChange={(e) => setIndex(Number(e.target.value))} disabled={!!user}>
                    {users.map((x, i) => (
                      <option key={who(x)} value={i}>
                        {who(x)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="g-level">Yetki düzeyi</Label>
                  <Select id="g-level" value={level} onChange={(e) => setLevel(e.target.value as 'ALL' | 'READ')}>
                    <option value="ALL">Tam yetki (okuma, yazma, tablo yönetimi)</option>
                    <option value="READ">Salt okunur (SELECT)</option>
                  </Select>
                </div>
              </>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" disabled={empty} loading={grant.isPending}>
              Yetki ver
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditDatabaseDialog({ db, users, onClose }: { db: DbItem; users: UserItem[]; onClose: () => void }) {
  const engine = useEngine();
  const [charset, setCharset] = useState(db.charset);
  const [collation, setCollation] = useState(db.collation);
  const [owner, setOwner] = useState(db.owner ?? '');
  const [newName, setNewName] = useState(db.name);
  const save = useDbAction((b: Record<string, unknown>) => api(dbUrl(db.name), { method: 'PATCH', body: { engine, ...b } }), 'Veritabanı güncellendi.');
  const changes: Record<string, string> = {};
  if (engine === 'postgres') {
    if (owner !== db.owner) changes.owner = owner;
    if (newName !== db.name) changes.newName = newName;
  } else {
    if (charset !== db.charset) changes.charset = charset;
    if (collation !== db.collation) changes.collation = collation;
  }
  const nameOk = newName === db.name || NAME_RE.test(newName);
  const collations = [...new Set([db.collation, ...({ utf8mb4: ['utf8mb4_unicode_ci', 'utf8mb4_general_ci', 'utf8mb4_turkish_ci', 'utf8mb4_bin'], utf8mb3: ['utf8mb3_unicode_ci', 'utf8mb3_general_ci', 'utf8mb3_turkish_ci'], latin1: ['latin1_swedish_ci', 'latin1_general_ci'] }[charset] ?? [])])].filter((c) => c.startsWith(`${charset}_`) || c === db.collation);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(changes, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="font-mono">{db.name}</span> düzenle
            </DialogTitle>
            <DialogDescription>
              {engine === 'postgres' ? 'Adı değiştirirken veritabanına açık bağlantı olmamalı; uygulama ayarlarını da güncelleyin.' : 'Yeni varsayılan, bundan sonra oluşturulan tablolara uygulanır. Mevcut tablolar ve veriler değişmez.'}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {engine === 'postgres' ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="e-name">Ad</Label>
                  <Input id="e-name" className="font-mono" value={newName} onChange={(e) => setNewName(e.target.value)} aria-invalid={!nameOk} />
                  {!nameOk && <FieldError message="Yalnızca harf, rakam ve _ (en fazla 64 karakter)." />}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="e-owner">Sahip</Label>
                  <Select id="e-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
                    {[...new Set([db.owner ?? '', ...users.map((u) => u.user)])].filter(Boolean).map((u) => (
                      <option key={u}>{u}</option>
                    ))}
                  </Select>
                </div>
              </>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="e-charset">Karakter seti</Label>
                  <Select
                    id="e-charset"
                    value={charset}
                    onChange={(e) => {
                      setCharset(e.target.value);
                      setCollation(e.target.value === db.charset ? db.collation : { utf8mb4: 'utf8mb4_unicode_ci', utf8mb3: 'utf8mb3_unicode_ci' }[e.target.value] ?? 'latin1_swedish_ci');
                    }}
                  >
                    {[...new Set([db.charset, 'utf8mb4', 'utf8mb3', 'latin1'])].map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="e-coll">Sıralama (collation)</Label>
                  <Select id="e-coll" value={collation} onChange={(e) => setCollation(e.target.value)}>
                    {collations.map((c) => (
                      <option key={c}>{c}</option>
                    ))}
                  </Select>
                </div>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" disabled={!Object.keys(changes).length || !nameOk} loading={save.isPending}>
              Kaydet
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ImportDialog({ db, onClose }: { db: DbItem; onClose: () => void }) {
  const engine = useEngine();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!file) return;
    setError(null);
    setPct(0);
    try {
      await ensureReauth();
      await uploadWithProgress(`/api/v1${dbUrl(db.name, `/import?engine=${engine}`)}`, file, setPct);
      toast.success(`${file.name} ${db.name} veritabanına aktarıldı.`);
      void qc.invalidateQueries({ queryKey: ['databases'] });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setPct(null);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && pct === null && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <span className="font-mono">{db.name}</span> içine SQL aktar
          </DialogTitle>
          <DialogDescription>
            Dosyadaki komutlar yalnızca bu veritabanında çalışır. Aynı adlı tablolar dosyada DROP TABLE varsa değiştirilir; gerekirse önce dışa aktarın.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => input.current?.click()} disabled={pct !== null}>
              <Upload />
              Dosya seç (.sql, .sql.gz)
            </Button>
            <span className="truncate text-[13px] text-muted-foreground">{file ? `${file.name} (${formatBytes(file.size)})` : 'Dosya seçilmedi'}</span>
            <input ref={input} type="file" accept=".sql,.gz" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
          {pct !== null && (
            <div className="space-y-1">
              <div className="h-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">{pct < 100 ? `Yükleniyor %${pct}` : 'Veritabanı içe aktarıyor…'}</p>
            </div>
          )}
          {error && <p className="rounded-md border border-danger/30 bg-danger/5 p-2 text-[13px] text-danger">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={pct !== null}>
            Vazgeç
          </Button>
          <Button onClick={() => void run()} disabled={!file} loading={pct !== null}>
            İçe aktar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
