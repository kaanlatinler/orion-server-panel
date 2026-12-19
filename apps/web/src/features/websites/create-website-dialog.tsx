'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { GitBranch, Upload } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Checkbox, Select } from '@/components/ui/switch';
import { api } from '@/lib/api';
import type { SourceType, WebsiteItem, WebsiteType } from '@/lib/types';
import { cn } from '@/lib/utils';
import { TYPE_INFO } from './labels';
import { useCandidates, useRuntimes, useWebsiteAction } from './queries';
import { appDirSchema, commandSchema, gitUrlSchema, parseEnvText } from './schemas';

const TYPES: WebsiteType[] = ['STATIC', 'PHP', 'NODE', 'PYTHON'];

const schema = z
  .object({
    site: z.string().min(1, 'Bir alan adı veya alt alan adı seçin.'),
    type: z.enum(['STATIC', 'PHP', 'NODE', 'PYTHON']),
    source: z.enum(['UPLOAD', 'GIT']),
    appDir: appDirSchema,
    spa: z.boolean(),
    phpVersion: z.string(),
    laravel: z.boolean(),
    runtimeId: z.string(),
    startCommand: z.string().trim().max(1024),
    nodeRuntime: z.string(),
    installDeps: z.boolean(),
    buildCommands: z.string().max(10_000),
    envText: z.string().max(64_000),
    gitUrl: z.string().trim(),
    gitBranch: z.string().trim(),
    gitUsername: z.string().trim().max(64),
    gitToken: z.string().max(512),
  })
  .superRefine((v, ctx) => {
    const isApp = v.type === 'NODE' || v.type === 'PYTHON';
    if (v.type === 'PHP' && !v.phpVersion) ctx.addIssue({ code: 'custom', path: ['phpVersion'], message: 'PHP sürümü seçin.' });
    if (isApp && !v.runtimeId) ctx.addIssue({ code: 'custom', path: ['runtimeId'], message: 'Çalışma ortamı seçin.' });
    if (isApp) {
      const r = commandSchema.safeParse(v.startCommand);
      if (!r.success) ctx.addIssue({ code: 'custom', path: ['startCommand'], message: r.error.issues[0]!.message });
    }
    for (const [i, line] of v.buildCommands.split('\n').entries()) {
      if (!line.trim()) continue;
      const r = commandSchema.safeParse(line);
      if (!r.success) ctx.addIssue({ code: 'custom', path: ['buildCommands'], message: `${i + 1}. satır: ${r.error.issues[0]!.message}` });
    }
    const env = parseEnvText(v.envText);
    if ('error' in env) ctx.addIssue({ code: 'custom', path: ['envText'], message: env.error });
    if (v.source === 'GIT') {
      const u = gitUrlSchema.safeParse(v.gitUrl);
      if (!u.success) ctx.addIssue({ code: 'custom', path: ['gitUrl'], message: u.error.issues[0]!.message });
      if (!v.gitBranch) ctx.addIssue({ code: 'custom', path: ['gitBranch'], message: 'Dal adı gerekli.' });
    }
  });

type Values = z.infer<typeof schema>;

const DEFAULT_START: Record<WebsiteType, string> = { STATIC: '', PHP: '', NODE: 'npm start', PYTHON: 'gunicorn -b 127.0.0.1:$PORT app:app' };

export function CreateWebsiteDialog({ open, onOpenChange, preselect }: { open: boolean; onOpenChange: (o: boolean) => void; preselect?: string }) {
  const router = useRouter();
  const [step, setStep] = useState<1 | 2>(1);
  const candidates = useCandidates(open);
  const runtimes = useRuntimes(open);
  const defaults: Values = useMemo(
    () => ({
      site: preselect ?? '',
      type: 'STATIC',
      source: 'UPLOAD',
      appDir: 'public_html',
      spa: false,
      phpVersion: '',
      laravel: false,
      runtimeId: '',
      startCommand: '',
      nodeRuntime: '',
      installDeps: true,
      buildCommands: '',
      envText: '',
      gitUrl: '',
      gitBranch: 'main',
      gitUsername: '',
      gitToken: '',
    }),
    [preselect],
  );
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: defaults });
  useEffect(() => {
    if (!open) {
      form.reset(defaults);
      setStep(1);
    }
  }, [open, form, defaults]);

  const type = form.watch('type');
  const source = form.watch('source');
  const laravel = form.watch('laravel');
  const isApp = type === 'NODE' || type === 'PYTHON';
  const php = runtimes.data?.php ?? [];
  const nodeRts = (runtimes.data?.runtimes ?? []).filter((r) => r.kind === 'node');
  const pyRts = (runtimes.data?.runtimes ?? []).filter((r) => r.kind === 'python');
  const appRts = type === 'NODE' ? nodeRts : pyRts;

  // Tür değişince türe uygun varsayılanları doldur.
  useEffect(() => {
    const cur = form.getValues();
    form.setValue('appDir', type === 'NODE' || type === 'PYTHON' ? 'app' : cur.appDir === 'app' ? 'public_html' : cur.appDir);
    form.setValue('startCommand', DEFAULT_START[type]);
    if (type === 'PHP' && !cur.phpVersion && php.length) form.setValue('phpVersion', php[php.length - 1]!.version);
    if (type === 'NODE') form.setValue('runtimeId', nodeRts[0]?.id ?? '');
    if (type === 'PYTHON') form.setValue('runtimeId', pyRts[0]?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, runtimes.data]);

  const create = useWebsiteAction(
    (v: Values) => {
      const [siteKind, siteId] = v.site.split(':') as ['domain' | 'subdomain', string];
      const env = parseEnvText(v.envText);
      const body: Record<string, unknown> = {
        siteKind,
        siteId,
        type: v.type,
        source: v.source,
        appDir: v.appDir,
        installDeps: v.installDeps,
        buildCommands: v.buildCommands,
        env: 'env' in env ? env.env : {},
      };
      if (v.type === 'STATIC') body.spa = v.spa;
      if (v.type === 'PHP') Object.assign(body, { phpVersion: v.phpVersion, laravel: v.laravel });
      if (v.type === 'STATIC' || v.type === 'PHP') body.nodeRuntime = v.nodeRuntime || null;
      if (v.type === 'NODE' || v.type === 'PYTHON') Object.assign(body, { runtimeId: v.runtimeId, startCommand: v.startCommand });
      if (v.source === 'GIT') body.git = { url: v.gitUrl, branch: v.gitBranch, username: v.gitUsername || null, token: v.gitToken || null };
      return api<WebsiteItem>('/websites', { method: 'POST', body });
    },
    (w) => (w.source === 'GIT' ? `${w.displayName} oluşturuldu. İlk dağıtım başladı.` : `${w.displayName} oluşturuldu. Şimdi dosyalarınızı yükleyebilirsiniz.`),
  );

  const { errors } = form.formState;
  const items = candidates.data ?? [];
  const goNext = async () => {
    if (await form.trigger(['site', 'type'])) setStep(2);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <form
          noValidate
          onSubmit={(e) => {
            // Adım 1'de Enter veya düğme değişimi formu göndermesin; yalnızca ilerlesin.
            if (step === 1) {
              e.preventDefault();
              void goNext();
              return;
            }
            void form.handleSubmit((v) =>
              create.mutate(v, { onSuccess: (w) => router.push(`/websites/${w.id}${w.source === 'GIT' ? '?tab=deploy' : '?tab=files'}`) }),
            )(e);
          }}
        >
          <DialogHeader>
            <DialogTitle>Web sitesi yayınla</DialogTitle>
            <DialogDescription>
              {step === 1 ? 'Adım 1 / 2: Adres ve yayın türü' : `Adım 2 / 2: ${TYPE_INFO[type].label} ayarları`}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="max-h-[65vh] overflow-y-auto">
            {step === 1 ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="site">Adres</Label>
                  <Select id="site" aria-invalid={!!errors.site} {...form.register('site')} disabled={!items.length}>
                    <option value="">
                      {candidates.isPending ? 'Yükleniyor…' : items.length ? 'Seçin' : 'Boşta alan adı veya alt alan adı yok'}
                    </option>
                    {items.map((c) => (
                      <option key={c.id} value={`${c.kind}:${c.id}`} disabled={c.status === 'DISABLED'}>
                        {c.displayName} {c.kind === 'subdomain' ? '(alt alan adı)' : ''} {c.status === 'DISABLED' ? '(devre dışı)' : ''}
                      </option>
                    ))}
                  </Select>
                  {errors.site ? (
                    <FieldError message={errors.site.message} />
                  ) : (
                    <FieldHint>
                      Her adrese bir web sitesi bağlanır. Yeni adres için{' '}
                      <Link className="underline" href="/domains?add=1">
                        alan adı
                      </Link>{' '}
                      veya alt alan adı ekleyin.
                    </FieldHint>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label>Yayın türü</Label>
                  <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
                    {TYPES.map((t) => {
                      const info = TYPE_INFO[t];
                      const active = type === t;
                      return (
                        <button
                          key={t}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => form.setValue('type', t)}
                          className={cn(
                            'flex items-start gap-2.5 rounded-md border p-3 text-left transition-colors',
                            active ? 'border-foreground/60 bg-muted' : 'hover:bg-muted/60',
                          )}
                        >
                          <info.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                          <span>
                            <span className="block text-[13px] font-medium">{info.label}</span>
                            <span className="block text-xs text-muted-foreground">{info.description}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label>Kaynak</Label>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        ['UPLOAD', Upload, 'Dosya yükleme', 'ZIP veya tek tek dosya yükleyin.'],
                        ['GIT', GitBranch, 'Git deposu', 'Depodan çek, derle ve yayınla.'],
                      ] as const
                    ).map(([s, Icon, label, desc]) => (
                      <button
                        key={s}
                        type="button"
                        role="radio"
                        aria-checked={source === s}
                        onClick={() => form.setValue('source', s as SourceType)}
                        className={cn(
                          'flex items-start gap-2.5 rounded-md border p-3 text-left transition-colors',
                          source === s ? 'border-foreground/60 bg-muted' : 'hover:bg-muted/60',
                        )}
                      >
                        <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                        <span>
                          <span className="block text-[13px] font-medium">{label}</span>
                          <span className="block text-xs text-muted-foreground">{desc}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {source === 'GIT' && (
                  <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-[1fr_10rem]">
                    <div className="space-y-1.5">
                      <Label htmlFor="gitUrl">Depo adresi (HTTPS)</Label>
                      <Input id="gitUrl" className="font-mono" placeholder="https://github.com/kullanici/proje.git" autoComplete="off" spellCheck={false} aria-invalid={!!errors.gitUrl} {...form.register('gitUrl')} />
                      <FieldError message={errors.gitUrl?.message} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="gitBranch">Dal</Label>
                      <Input id="gitBranch" className="font-mono" aria-invalid={!!errors.gitBranch} {...form.register('gitBranch')} />
                      <FieldError message={errors.gitBranch?.message} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="gitUsername">Kullanıcı adı (özel depo)</Label>
                      <Input id="gitUsername" autoComplete="off" placeholder="İsteğe bağlı" {...form.register('gitUsername')} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="gitToken">Erişim token&apos;ı</Label>
                      <Input id="gitToken" type="password" autoComplete="new-password" placeholder="İsteğe bağlı" {...form.register('gitToken')} />
                    </div>
                    <p className="text-xs text-muted-foreground sm:col-span-2">
                      Özel depolar için GitHub&apos;da yalnızca bu depoya okuma izni olan bir fine-grained token oluşturun. Token şifrelenerek saklanır ve
                      loglarda görünmez.
                    </p>
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="appDir">{isApp ? 'Uygulama dizini' : 'Proje dizini'}</Label>
                    <Input id="appDir" className="font-mono" aria-invalid={!!errors.appDir} {...form.register('appDir')} />
                    {errors.appDir ? (
                      <FieldError message={errors.appDir.message} />
                    ) : (
                      <FieldHint>Site kök dizinine göre. {source === 'GIT' ? 'Depo buraya çekilir.' : 'Dosyalar buraya yüklenir.'}</FieldHint>
                    )}
                  </div>

                  {type === 'PHP' && (
                    <div className="space-y-1.5">
                      <Label htmlFor="phpVersion">PHP sürümü</Label>
                      <Select id="phpVersion" aria-invalid={!!errors.phpVersion} {...form.register('phpVersion')}>
                        <option value="">{runtimes.isPending ? 'Yükleniyor…' : php.length ? 'Seçin' : 'Kurulu PHP-FPM yok'}</option>
                        {php.map((p) => (
                          <option key={p.version} value={p.version}>
                            PHP {p.version}
                            {p.running ? '' : ' (servis çalışmıyor)'}
                          </option>
                        ))}
                      </Select>
                      {errors.phpVersion ? (
                        <FieldError message={errors.phpVersion.message} />
                      ) : (
                        !php.length && !runtimes.isPending && <FieldHint>Sunucuda kurun: sudo apt install php8.3-fpm</FieldHint>
                      )}
                    </div>
                  )}

                  {isApp && (
                    <div className="space-y-1.5">
                      <Label htmlFor="runtimeId">{type === 'NODE' ? 'Node.js sürümü' : 'Python sürümü'}</Label>
                      <Select id="runtimeId" aria-invalid={!!errors.runtimeId} {...form.register('runtimeId')}>
                        <option value="">{runtimes.isPending ? 'Yükleniyor…' : appRts.length ? 'Seçin' : 'Kurulu sürüm yok'}</option>
                        {appRts.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label}
                          </option>
                        ))}
                      </Select>
                      {errors.runtimeId ? (
                        <FieldError message={errors.runtimeId.message} />
                      ) : (
                        type === 'NODE' && (
                          <FieldHint>
                            Başka bir sürüm için{' '}
                            <Link className="underline" href="/applications">
                              Uygulamalar
                            </Link>{' '}
                            sayfasından Node.js kurun.
                          </FieldHint>
                        )
                      )}
                    </div>
                  )}
                </div>

                {type === 'STATIC' && (
                  <label className="flex items-start gap-2 text-[13px]">
                    <Checkbox className="mt-0.5" {...form.register('spa')} />
                    <span>
                      Tek sayfa uygulaması (SPA)
                      <span className="block text-xs text-muted-foreground">Bulunamayan adresler index.html&apos;e yönlendirilir (React, Vue router).</span>
                    </span>
                  </label>
                )}
                {type === 'PHP' && (
                  <label className="flex items-start gap-2 text-[13px]">
                    <Checkbox className="mt-0.5" {...form.register('laravel')} />
                    <span>
                      Laravel projesi
                      <span className="block text-xs text-muted-foreground">
                        Document root olarak <span className="font-mono">{form.watch('appDir') || '…'}/public</span> kullanılır.
                        {laravel && ' Dağıtımda composer install çalışır; .env dosyasını dosya yükleme ile ekleyin.'}
                      </span>
                    </span>
                  </label>
                )}

                {isApp && (
                  <div className="space-y-1.5">
                    <Label htmlFor="startCommand">Başlatma komutu</Label>
                    <Input id="startCommand" className="font-mono" aria-invalid={!!errors.startCommand} {...form.register('startCommand')} />
                    {errors.startCommand ? (
                      <FieldError message={errors.startCommand.message} />
                    ) : (
                      <FieldHint>
                        Uygulama <span className="font-mono">$PORT</span> ortam değişkenindeki portu 127.0.0.1 üzerinde dinlemeli. Port otomatik atanır.
                        Kabuk operatörleri (&&, |, ;) kullanılamaz.
                      </FieldHint>
                    )}
                  </div>
                )}

                {(type === 'STATIC' || type === 'PHP') && (
                  <div className="space-y-1.5">
                    <Label htmlFor="nodeRuntime">Derleme için Node.js</Label>
                    <Select id="nodeRuntime" {...form.register('nodeRuntime')}>
                      <option value="">Kullanma</option>
                      {nodeRts.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                    </Select>
                    <FieldHint>Varlık derlemesi (npm run build) gerekiyorsa seçin.</FieldHint>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="buildCommands">Derleme komutları</Label>
                  <Textarea
                    id="buildCommands"
                    rows={3}
                    className="font-mono text-xs"
                    placeholder={type === 'PHP' ? 'php artisan migrate --force\nnpm run build' : type === 'PYTHON' ? 'python manage.py collectstatic --noinput' : 'npm run build'}
                    aria-invalid={!!errors.buildCommands}
                    {...form.register('buildCommands')}
                  />
                  {errors.buildCommands ? (
                    <FieldError message={errors.buildCommands.message} />
                  ) : (
                    <FieldHint>Her satır ayrı bir komut. Bağımlılık kurulumundan sonra proje dizininde site kullanıcısıyla çalışır.</FieldHint>
                  )}
                </div>
                <label className="flex items-start gap-2 text-[13px]">
                  <Checkbox className="mt-0.5" {...form.register('installDeps')} />
                  <span>
                    Bağımlılıkları otomatik kur
                    <span className="block text-xs text-muted-foreground">
                      composer.json, package.json veya requirements.txt bulunursa dağıtımda composer install, npm ci/install veya pip install çalışır.
                    </span>
                  </span>
                </label>

                {(isApp || type === 'PHP') && (
                  <div className="space-y-1.5">
                    <Label htmlFor="envText">Ortam değişkenleri</Label>
                    <Textarea id="envText" rows={3} className="font-mono text-xs" placeholder={'NODE_ENV=production\nDATABASE_URL=mysql://…'} aria-invalid={!!errors.envText} {...form.register('envText')} />
                    {errors.envText ? <FieldError message={errors.envText.message} /> : <FieldHint>ANAHTAR=değer biçiminde, her satıra bir tane. Şifrelenerek saklanır.</FieldHint>}
                  </div>
                )}
              </>
            )}
          </DialogBody>
          <DialogFooter>
            {step === 1 ? (
              <>
                <Button key="cancel" type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                  Vazgeç
                </Button>
                <Button key="next" type="button" onClick={() => void goNext()} disabled={!items.length}>
                  Devam
                </Button>
              </>
            ) : (
              <>
                <Button key="back" type="button" variant="secondary" onClick={() => setStep(1)} disabled={create.isPending}>
                  Geri
                </Button>
                <Button key="submit" type="submit" loading={create.isPending}>
                  {source === 'GIT' ? 'Oluştur ve dağıt' : 'Oluştur'}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
