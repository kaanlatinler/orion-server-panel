'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { GitBranch, History, Square, Unplug } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import type { WebsiteItem } from '@/lib/types';
import { cn } from '@/lib/utils';
import { formatDateTime } from '../hosting/format';
import { DeployStatusBadge, duration, TRIGGER_LABEL } from './labels';
import { useDeployment, useDeployments, useWebsiteAction } from './queries';
import { gitUrlSchema } from './schemas';

export function DeployTab({ w }: { w: WebsiteItem }) {
  const list = useDeployments(w.id);
  const [selected, setSelected] = useState<string | null>(null);
  const current = selected ?? list.data?.[0]?.id ?? null;

  return (
    <div className="space-y-4">
      <GitCard w={w} />
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card className="overflow-hidden">
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-1.5">
              <History className="size-4" /> Geçmiş
            </CardTitle>
          </CardHeader>
          {list.isPending ? (
            <div className="space-y-2 p-3">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          ) : !list.data?.length ? (
            <p className="p-4 text-[13px] text-muted-foreground">Henüz dağıtım yapılmadı.</p>
          ) : (
            <ul className="max-h-[32rem] divide-y overflow-y-auto">
              {list.data.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(d.id)}
                    className={cn('w-full px-3 py-2.5 text-left transition-colors hover:bg-muted/60', current === d.id && 'bg-muted')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <DeployStatusBadge status={d.status} />
                      <span className="text-xs text-muted-foreground">{duration(d.startedAt, d.finishedAt)}</span>
                    </div>
                    <div className="mt-1 truncate text-[13px]">
                      {d.commit ? <span className="font-mono text-xs">{d.commit.slice(0, 7)} </span> : null}
                      {d.commitMessage ?? TRIGGER_LABEL[d.trigger] ?? d.trigger}
                    </div>
                    <div className="text-xs text-muted-foreground">{formatDateTime(d.createdAt)}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {current ? (
          <DeploymentLog websiteId={w.id} id={current} />
        ) : (
          <Card>
            <EmptyState icon={History} title="Dağıtım günlüğü" description="Sağ üstteki Dağıt düğmesiyle ilk dağıtımı başlatın. Adımlar burada canlı görünür." />
          </Card>
        )}
      </div>
    </div>
  );
}

function DeploymentLog({ websiteId, id }: { websiteId: string; id: string }) {
  const listRunning = useDeployments(websiteId).data?.find((d) => d.id === id);
  const live = listRunning ? listRunning.status === 'RUNNING' || listRunning.status === 'QUEUED' : false;
  const q = useDeployment(websiteId, id, live);
  const d = q.data;
  const running = d ? d.status === 'RUNNING' || d.status === 'QUEUED' : live;
  const pre = useRef<HTMLPreElement>(null);
  const [follow, setFollow] = useState(true);
  const cancel = useWebsiteAction(() => api(`/websites/${websiteId}/deployments/${id}/cancel`, { method: 'POST' }), 'Dağıtım iptal ediliyor…');

  useEffect(() => {
    if (follow && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [d?.log, follow]);

  return (
    <Card className="flex min-w-0 flex-col overflow-hidden">
      <CardHeader className="border-b">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex items-center gap-2">
            Günlük {d && <DeployStatusBadge status={d.status} />}
          </CardTitle>
          <CardDescription className="truncate">
            {d ? `${formatDateTime(d.createdAt)} · ${TRIGGER_LABEL[d.trigger] ?? d.trigger} · ${duration(d.startedAt, d.finishedAt)}` : 'Yükleniyor…'}
          </CardDescription>
        </div>
        {running && (
          <Button variant="secondary" size="sm" loading={cancel.isPending} onClick={() => cancel.mutate()}>
            <Square />
            İptal et
          </Button>
        )}
      </CardHeader>
      {d?.error && <div className="border-b bg-danger/5 px-4 py-2 text-[13px] text-danger">{d.error}</div>}
      <pre
        ref={pre}
        onScroll={(e) => {
          const el = e.currentTarget;
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
        }}
        className="h-[28rem] overflow-auto whitespace-pre-wrap break-all bg-surface-2 p-4 font-mono text-xs leading-relaxed"
      >
        {d?.log ?? ''}
        {running && <span className="inline-block h-3 w-1.5 animate-pulse bg-muted-foreground align-middle" />}
      </pre>
    </Card>
  );
}

const gitSchema = z.object({
  url: gitUrlSchema,
  branch: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/, 'Geçersiz dal adı.'),
  username: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{0,64}$/, 'Geçersiz kullanıcı adı.'),
  token: z
    .string()
    .max(512)
    .refine((v) => !/\s/.test(v), 'Token boşluk içeremez.'),
});
type GitValues = z.infer<typeof gitSchema>;

function GitCard({ w }: { w: WebsiteItem }) {
  const g = w.git;
  const initial = useMemo<GitValues>(() => ({ url: g?.url ?? '', branch: g?.branch ?? 'main', username: g?.username ?? '', token: '' }), [g]);
  const form = useForm<GitValues>({ resolver: zodResolver(gitSchema), defaultValues: initial });
  useEffect(() => form.reset(initial), [initial, form]);
  const [editing, setEditing] = useState(!g);
  const [removeToken, setRemoveToken] = useState(false);
  const [disconnect, setDisconnect] = useState(false);
  useEffect(() => setEditing(!g), [g]);

  const save = useWebsiteAction(
    (git: Record<string, unknown> | null) => api<WebsiteItem>(`/websites/${w.id}`, { method: 'PATCH', body: { git } }),
    (r) => (r.git ? 'Git ayarları kaydedildi. Değişiklik bir sonraki dağıtımda uygulanır.' : 'Git bağlantısı kaldırıldı. Dosyalar korunuyor.'),
  );
  const { errors, isDirty } = form.formState;

  const submit = (v: GitValues) => {
    const body: Record<string, unknown> = { url: v.url, branch: v.branch, username: v.username || null };
    if (v.token) body.token = v.token;
    else if (removeToken) body.token = null;
    save.mutate(body, { onSuccess: () => setRemoveToken(false) });
  };

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-1.5">
            <GitBranch className="size-4" /> Git deposu
          </CardTitle>
          <CardDescription>
            {g
              ? 'Dağıt: depo çekilir, bağımlılıklar kurulur, derleme komutları çalışır ve uygulama yeniden başlatılır.'
              : 'Bu site dosya yükleme ile yayınlanıyor. Depo bağlarsanız sonraki dağıtımlar depodan çekilir.'}
          </CardDescription>
        </div>
        {g && !editing && (
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
              Düzenle
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDisconnect(true)}>
              <Unplug />
              Bağlantıyı kaldır
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent>
        {g && !editing ? (
          <dl className="grid gap-3 text-[13px] sm:grid-cols-4">
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">Depo</dt>
              <dd className="truncate font-mono text-xs" title={g.url}>
                {g.url}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Dal</dt>
              <dd className="font-mono text-xs">{g.branch}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Kimlik bilgisi</dt>
              <dd className="text-xs">{g.hasToken ? `Token kayıtlı${g.username ? ` (${g.username})` : ''}` : 'Yok (herkese açık depo)'}</dd>
            </div>
            {g.lastCommit && (
              <div className="sm:col-span-4">
                <dt className="text-xs text-muted-foreground">Yayındaki commit</dt>
                <dd className="truncate text-xs">
                  <span className="font-mono">{g.lastCommit.slice(0, 7)}</span> {g.lastCommitMessage}
                </dd>
              </div>
            )}
          </dl>
        ) : (
          <form className="grid gap-3 sm:grid-cols-[1fr_10rem]" noValidate onSubmit={form.handleSubmit(submit)}>
            <div className="space-y-1.5">
              <Label htmlFor="git-url">Depo adresi (HTTPS)</Label>
              <Input id="git-url" className="font-mono" placeholder="https://github.com/kullanici/proje.git" spellCheck={false} aria-invalid={!!errors.url} {...form.register('url')} />
              <FieldError message={errors.url?.message} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="git-branch">Dal</Label>
              <Input id="git-branch" className="font-mono" aria-invalid={!!errors.branch} {...form.register('branch')} />
              <FieldError message={errors.branch?.message} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="git-user">Kullanıcı adı</Label>
              <Input id="git-user" autoComplete="off" placeholder="İsteğe bağlı" aria-invalid={!!errors.username} {...form.register('username')} />
              <FieldError message={errors.username?.message} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="git-token">Erişim token&apos;ı</Label>
              <Input
                id="git-token"
                type="password"
                autoComplete="new-password"
                placeholder={g?.hasToken ? 'Kayıtlı (değiştirmek için yazın)' : 'İsteğe bağlı'}
                aria-invalid={!!errors.token}
                {...form.register('token')}
              />
              <FieldError message={errors.token?.message} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
              <FieldHint>
                Token şifrelenerek saklanır, depo adresine veya loglara yazılmaz.
                {g?.hasToken && (
                  <label className="ml-2 inline-flex items-center gap-1.5">
                    <input type="checkbox" checked={removeToken} onChange={(e) => setRemoveToken(e.target.checked)} /> Kayıtlı token&apos;ı sil
                  </label>
                )}
              </FieldHint>
              <div className="flex gap-2">
                {g && (
                  <Button type="button" variant="ghost" onClick={() => (form.reset(initial), setEditing(false))}>
                    Vazgeç
                  </Button>
                )}
                <Button type="submit" variant={g ? 'default' : 'secondary'} disabled={!isDirty && !removeToken} loading={save.isPending}>
                  {g ? 'Kaydet' : 'Depoyu bağla'}
                </Button>
              </div>
            </div>
          </form>
        )}
      </CardContent>
      <ConfirmDialog
        open={disconnect}
        onOpenChange={setDisconnect}
        title="Git bağlantısı kaldırılsın mı?"
        description="Depo adresi ve kayıtlı token silinir. Sunucudaki dosyalar olduğu gibi kalır; site dosya yükleme ile yönetilmeye devam eder."
        confirmLabel="Bağlantıyı kaldır"
        loading={save.isPending}
        onConfirm={() => save.mutate(null, { onSuccess: () => setDisconnect(false) })}
      />
    </Card>
  );
}
