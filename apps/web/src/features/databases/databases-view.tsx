'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Database, Download, KeyRound, Link2, MoreHorizontal, Plus, RefreshCw, ShieldCheck, Trash2, Upload, UserPlus, Users, X } from 'lucide-react';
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
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox, Select } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, errorMessage } from '@/lib/api';
import { uploadWithProgress } from '@/lib/upload';
import { CopyButton } from '../hosting/copy-button';
import { formatDate } from '../hosting/format';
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
  tables: number;
  protected: boolean;
  managed: boolean;
  createdAt: string | null;
  grants: Grant[];
}
interface UserItem {
  user: string;
  host: string;
  protected: boolean;
  managed: boolean;
  grants: Grant[];
}
interface Overview {
  version: string;
  databases: DbItem[];
  users: UserItem[];
}

const LEVEL_LABEL: Record<Level, string> = { ALL: 'Tam yetki', READ: 'Salt okunur', CUSTOM: 'Özel' };
const NAME_RE = /^[A-Za-z0-9_]{1,64}$/;
const USER_RE = /^[A-Za-z0-9_]{1,32}$/;
const PASS_RE = /^[\x21-\x7e]{8,128}$/;

/** Güçlü rastgele parola (MySQL ve kabuk için güvenli karakterler). */
function generatePassword(len = 20): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_.!#%+=';
  const buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join('');
}

function useOverview() {
  return useQuery({ queryKey: ['databases'], queryFn: () => api<Overview>('/databases') });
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
  const q = useOverview();
  const [tab, setTab] = useState('databases');
  const [createDb, setCreateDb] = useState(false);
  const [createUser, setCreateUser] = useState(false);
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Veritabanları"
        description={
          <>
            MySQL veritabanları ve kullanıcıları. Uygulamalarınız <span className="font-mono">localhost:3306</span> adresinden bağlanır.
            {q.data && <span className="ml-1 text-muted-foreground">MySQL {q.data.version}</span>}
          </>
        }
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
      )}
      <CreateDatabaseDialog open={createDb} onOpenChange={setCreateDb} />
      <CreateUserDialog open={createUser} onOpenChange={setCreateUser} />
    </PageContainer>
  );
}

function DatabasesTable({ data, onCreate }: { data: Overview; onCreate: () => void }) {
  const [showSystem, setShowSystem] = useState(false);
  const [drop, setDrop] = useState<DbItem | null>(null);
  const [grantFor, setGrantFor] = useState<DbItem | null>(null);
  const [importFor, setImportFor] = useState<DbItem | null>(null);
  const adopt = useDbAction((name: string) => api(`/databases/${name}/adopt`, { method: 'POST' }), (_r, n) => `${n} panele bağlandı.`);
  const remove = useDbAction((name: string) => api(`/databases/${name}`, { method: 'DELETE' }), (_r, n) => `${n} silindi.`);
  const revoke = useDbAction((g: Grant) => api('/databases/grants/revoke', { method: 'POST', body: { username: g.user, host: g.host, database: g.database } }), 'Yetki kaldırıldı.');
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
            <TH>Oluşturulma</TH>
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
                {d.protected ? (
                  <Badge className="ml-2">Sistem</Badge>
                ) : (
                  !d.managed && (
                    <Badge tone="warning" className="ml-2" title="Panel dışında oluşturulmuş. Yönetmek için panele bağlayın.">
                      Harici
                    </Badge>
                  )
                )}
              </TD>
              <TD className="text-right text-[13px] text-muted-foreground">{formatBytes(d.sizeBytes)}</TD>
              <TD className="text-right text-[13px] text-muted-foreground">{d.tables}</TD>
              <TD>
                <div className="flex flex-wrap gap-1">
                  {d.grants.length === 0 && <span className="text-xs text-muted-foreground">—</span>}
                  {d.grants.map((g) => (
                    <span key={`${g.user}@${g.host}`} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]" title={g.privileges.join(', ')}>
                      <span className="font-mono">{g.user}</span>
                      <span className="text-muted-foreground">{LEVEL_LABEL[g.level]}</span>
                      {d.managed && (
                        <button type="button" aria-label={`${g.user} yetkisini kaldır`} className="text-muted-foreground hover:text-danger" onClick={() => revoke.mutate(g)}>
                          <X className="size-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </TD>
              <TD className="whitespace-nowrap text-[13px] text-muted-foreground">{formatDate(d.createdAt)}</TD>
              <TD>
                {!d.protected && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`${d.name} işlemleri`}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {d.managed ? (
                        <>
                          <DropdownMenuItem onSelect={() => setGrantFor(d)}>
                            <ShieldCheck />
                            Kullanıcıya yetki ver
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <a href={`/api/v1/databases/${d.name}/export`}>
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
                        </>
                      ) : (
                        <DropdownMenuItem onSelect={() => adopt.mutate(d.name)}>
                          <Link2 />
                          Panele bağla
                        </DropdownMenuItem>
                      )}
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
        description="Veritabanı ve içindeki tüm tablolar kalıcı olarak silinir. Gerekirse önce SQL olarak dışa aktarın. Bu işlem için parolanız istenebilir."
        confirmLabel="Kalıcı olarak sil"
        confirmText={drop?.name}
        loading={remove.isPending}
        onConfirm={() => drop && remove.mutate(drop.name, { onSuccess: () => setDrop(null) })}
      />
      {grantFor && <GrantDialog db={grantFor} users={data.users.filter((u) => u.managed)} onClose={() => setGrantFor(null)} />}
      {importFor && <ImportDialog db={importFor} onClose={() => setImportFor(null)} />}
    </Card>
  );
}

function UsersTable({ data, onCreate }: { data: Overview; onCreate: () => void }) {
  const [drop, setDrop] = useState<UserItem | null>(null);
  const [pwFor, setPwFor] = useState<UserItem | null>(null);
  const [grantFor, setGrantFor] = useState<UserItem | null>(null);
  const adopt = useDbAction((u: UserItem) => api('/databases/users/adopt', { method: 'POST', body: { username: u.user, host: u.host } }), (_r, u) => `${u.user} panele bağlandı.`);
  const remove = useDbAction((u: UserItem) => api('/databases/users/delete', { method: 'POST', body: { username: u.user, host: u.host } }), (_r, u) => `${u.user} silindi.`);
  const revoke = useDbAction((g: Grant) => api('/databases/grants/revoke', { method: 'POST', body: { username: g.user, host: g.host, database: g.database } }), 'Yetki kaldırıldı.');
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
                {!u.managed && (
                  <Badge tone="warning" className="ml-2">
                    Harici
                  </Badge>
                )}
              </TD>
              <TD className="font-mono text-xs text-muted-foreground">{u.host}</TD>
              <TD>
                <div className="flex flex-wrap gap-1">
                  {u.grants.length === 0 && <span className="text-xs text-muted-foreground">Yetki yok</span>}
                  {u.grants.map((g) => (
                    <span key={g.database} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]" title={g.privileges.join(', ')}>
                      <span className="font-mono">{g.database}</span>
                      <span className="text-muted-foreground">{LEVEL_LABEL[g.level]}</span>
                      {u.managed && data.databases.find((d) => d.name === g.database)?.managed && (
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
                    {u.managed ? (
                      <>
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
                      </>
                    ) : (
                      <DropdownMenuItem onSelect={() => adopt.mutate(u)}>
                        <Link2 />
                        Panele bağla
                      </DropdownMenuItem>
                    )}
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
        title={`${drop?.user} kullanıcısı silinsin mi?`}
        description="Bu kullanıcıyla bağlanan uygulamalar veritabanına erişemez. Veritabanları silinmez. Bu işlem için parolanız istenebilir."
        confirmLabel="Kullanıcıyı sil"
        loading={remove.isPending}
        onConfirm={() => drop && remove.mutate(drop, { onSuccess: () => setDrop(null) })}
      />
      {pwFor && <PasswordDialog user={pwFor} onClose={() => setPwFor(null)} />}
      {grantFor && <GrantDialog user={grantFor} databases={data.databases.filter((d) => d.managed)} users={[grantFor]} onClose={() => setGrantFor(null)} />}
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

function CreateDatabaseDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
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
                  ['Port', '3306'],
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
                    <span className="truncate">{`mysql://${created.user}:${encodeURIComponent(created.password!)}@localhost:3306/${created.name}`}</span>
                    <CopyButton value={`mysql://${created.user}:${encodeURIComponent(created.password!)}@localhost:3306/${created.name}`} />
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
              const body: Record<string, unknown> = { name, charset };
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
                <div className="space-y-1.5">
                  <Label htmlFor="db-charset">Karakter seti</Label>
                  <Select id="db-charset" value={charset} onChange={(e) => setCharset(e.target.value)}>
                    <option value="utf8mb4">utf8mb4 (önerilen)</option>
                    <option value="utf8mb3">utf8mb3</option>
                    <option value="latin1">latin1</option>
                  </Select>
                </div>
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
            create.mutate({ username, host, password }, { onSuccess: () => onOpenChange(false) });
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
            <div className="space-y-1.5">
              <Label htmlFor="u-host">Bağlantı adresi</Label>
              <Select id="u-host" value={host} onChange={(e) => setHost(e.target.value)}>
                <option value="localhost">localhost (yalnızca bu sunucu, önerilen)</option>
                <option value="127.0.0.1">127.0.0.1 (TCP ile yerel)</option>
                <option value="%">% (her yerden; MySQL dışarı açıksa riskli)</option>
              </Select>
            </div>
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
  const [password, setPassword] = useState(() => generatePassword());
  const [submitted, setSubmitted] = useState(false);
  const save = useDbAction((pw: string) => api(`/databases/users/${user.user}/password`, { method: 'POST', body: { host: user.host, password: pw } }), 'Parola değiştirildi. Uygulama ayarlarını güncellemeyi unutmayın.');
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
  const [who, setWho] = useState(user ? `${user.user}@${user.host}` : users[0] ? `${users[0].user}@${users[0].host}` : '');
  const [level, setLevel] = useState<'ALL' | 'READ'>('ALL');
  const grant = useDbAction((b: Record<string, unknown>) => api('/databases/grants', { method: 'POST', body: b }), 'Yetki verildi.');
  const [u, h] = who.split('@');
  const empty = db ? users.length === 0 : (databases ?? []).length === 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!target || !who) return;
            grant.mutate({ username: u, host: h, database: target, level }, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>Veritabanı yetkisi ver</DialogTitle>
            <DialogDescription>Kullanıcının bu veritabanındaki mevcut yetkileri seçilen düzeyle değiştirilir.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {empty ? (
              <p className="text-[13px] text-muted-foreground">{db ? 'Önce panelde yönetilen bir kullanıcı oluşturun.' : 'Önce panelde yönetilen bir veritabanı oluşturun.'}</p>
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
                  <Select id="g-user" value={who} onChange={(e) => setWho(e.target.value)} disabled={!!user}>
                    {users.map((x) => (
                      <option key={`${x.user}@${x.host}`} value={`${x.user}@${x.host}`}>
                        {x.user}@{x.host}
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

function ImportDialog({ db, onClose }: { db: DbItem; onClose: () => void }) {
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
      await uploadWithProgress(`/api/v1/databases/${db.name}/import`, file, setPct);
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
              .sql dosyası seç
            </Button>
            <span className="truncate text-[13px] text-muted-foreground">{file ? `${file.name} (${formatBytes(file.size)})` : 'Dosya seçilmedi'}</span>
            <input ref={input} type="file" accept=".sql" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
          {pct !== null && (
            <div className="space-y-1">
              <div className="h-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">{pct < 100 ? `Yükleniyor %${pct}` : 'MySQL içe aktarıyor…'}</p>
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
