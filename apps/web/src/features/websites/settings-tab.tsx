'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Textarea } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Checkbox, Select } from '@/components/ui/switch';
import { api } from '@/lib/api';
import type { WebsiteItem } from '@/lib/types';
import { CopyButton } from '../hosting/copy-button';
import { docRootSchema } from '../hosting/site-settings-card';
import { useRuntimes, useWebsiteAction } from './queries';
import { appDirSchema, commandSchema } from './schemas';

const schema = z
  .object({
    appDir: appDirSchema,
    documentRoot: z.union([docRootSchema, z.literal('')]),
    spa: z.boolean(),
    laravel: z.boolean(),
    phpVersion: z.string(),
    memoryLimitMb: z.coerce.number().int().min(32, 'En az 32').max(8192, 'En fazla 8192'),
    uploadMaxMb: z.coerce.number().int().min(1, 'En az 1').max(4096, 'En fazla 4096'),
    maxExecutionTime: z.coerce.number().int().min(5, 'En az 5').max(3600, 'En fazla 3600'),
    maxChildren: z.coerce.number().int().min(1, 'En az 1').max(100, 'En fazla 100'),
    displayErrors: z.boolean(),
    nodeRuntime: z.string(),
    runtimeId: z.string(),
    startCommand: z.string(),
    installDeps: z.boolean(),
    buildCommands: z.string().max(10_000),
  })
  .superRefine((v, ctx) => {
    for (const [i, line] of v.buildCommands.split('\n').entries()) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const r = commandSchema.safeParse(line);
      if (!r.success) ctx.addIssue({ code: 'custom', path: ['buildCommands'], message: `${i + 1}. satır: ${r.error.issues[0]!.message}` });
    }
  });

type Values = z.input<typeof schema>;
type Parsed = z.output<typeof schema>;

function toValues(w: WebsiteItem): Values {
  const p = w.phpSettings;
  return {
    appDir: w.appDir,
    documentRoot: w.application ? '' : w.site.relativeDocumentRoot,
    spa: w.spa,
    laravel: w.laravel,
    phpVersion: w.phpVersion ?? '',
    memoryLimitMb: p?.memoryLimitMb ?? 256,
    uploadMaxMb: p?.uploadMaxMb ?? 64,
    maxExecutionTime: p?.maxExecutionTime ?? 60,
    maxChildren: p?.maxChildren ?? 5,
    displayErrors: p?.displayErrors ?? false,
    nodeRuntime: w.nodeRuntime ?? '',
    runtimeId: w.application?.runtimeId ?? '',
    startCommand: w.application?.startCommand ?? '',
    installDeps: w.installDeps,
    buildCommands: w.buildCommands,
  };
}

export function SettingsTab({ w }: { w: WebsiteItem }) {
  const isApp = !!w.application;
  const runtimes = useRuntimes();
  const initial = useMemo(() => toValues(w), [w]);
  const form = useForm<Values, unknown, Parsed>({ resolver: zodResolver(schema), defaultValues: initial });
  useEffect(() => form.reset(initial), [initial, form]);
  const { errors, isDirty, dirtyFields } = form.formState;

  const save = useWebsiteAction(
    (body: Record<string, unknown>) => api<WebsiteItem>(`/websites/${w.id}`, { method: 'PATCH', body }),
    isApp ? 'Ayarlar kaydedildi ve uygulama yeniden başlatıldı.' : 'Ayarlar kaydedildi ve yapılandırma uygulandı.',
  );

  const submit = (v: Parsed) => {
    const d = dirtyFields as Partial<Record<keyof Values, boolean>>;
    const body: Record<string, unknown> = {};
    if (d.appDir) body.appDir = v.appDir;
    if (d.documentRoot && v.documentRoot) body.documentRoot = v.documentRoot;
    if (d.spa) body.spa = v.spa;
    if (d.laravel) body.laravel = v.laravel;
    if (d.phpVersion) body.phpVersion = v.phpVersion;
    if (d.memoryLimitMb || d.uploadMaxMb || d.maxExecutionTime || d.maxChildren || d.displayErrors) {
      body.phpSettings = { memoryLimitMb: v.memoryLimitMb, uploadMaxMb: v.uploadMaxMb, maxExecutionTime: v.maxExecutionTime, maxChildren: v.maxChildren, displayErrors: v.displayErrors };
    }
    if (d.nodeRuntime) body.nodeRuntime = v.nodeRuntime || null;
    if (d.runtimeId) body.runtimeId = v.runtimeId;
    if (d.startCommand) {
      const r = commandSchema.safeParse(v.startCommand);
      if (!r.success) return form.setError('startCommand', { message: r.error.issues[0]!.message });
      body.startCommand = v.startCommand;
    }
    if (d.installDeps) body.installDeps = v.installDeps;
    if (d.buildCommands) body.buildCommands = v.buildCommands;
    save.mutate(body);
  };

  const php = runtimes.data?.php ?? [];
  const rts = (runtimes.data?.runtimes ?? []).filter((r) => r.kind === (w.type === 'PYTHON' ? 'python' : 'node'));
  const nodeRts = (runtimes.data?.runtimes ?? []).filter((r) => r.kind === 'node');

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Özet</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-2">
            <Item label="Proje dizini" mono copy={w.appPath} />
            {isApp ? (
              <>
                <Item label="Yerel port" mono value={`127.0.0.1:${w.application!.port}`} />
                <Item label="Systemd servisi" mono copy={`${w.application!.serviceName}.service`} />
                <Item label="Çalışma ortamı" value={rts.find((r) => r.id === w.application!.runtimeId)?.label ?? w.application!.runtimeId} />
              </>
            ) : (
              <Item label="Yayınlanan dizin (document root)" mono copy={w.site.documentRoot} />
            )}
            {w.git && <Item label="Git deposu" mono value={`${w.git.url} (${w.git.branch})`} />}
            <Item label="Ortam değişkeni" value={w.envCount === null ? 'Çözülemedi (APP_SECRET değişmiş olabilir)' : `${w.envCount} adet`} />
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>Yapılandırma</CardTitle>
            <CardDescription>
              Değişiklikler Nginx{w.type === 'PHP' ? ', PHP-FPM havuzu' : ''}
              {isApp ? ' ve systemd servisi' : ''} yapılandırmasına yazılır ve test edilir. Hata olursa önceki yapılandırma korunur.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" noValidate onSubmit={form.handleSubmit(submit)}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="appDir" label="Proje dizini" error={errors.appDir?.message} hint="Site kök dizinine göre.">
                <Input id="appDir" className="font-mono" aria-invalid={!!errors.appDir} {...form.register('appDir')} />
              </Field>
              {!isApp && (
                <Field id="documentRoot" label="Document root" error={errors.documentRoot?.message} hint="Proje dizininin içinde olmalı. Laravel için …/public.">
                  <Input id="documentRoot" className="font-mono" aria-invalid={!!errors.documentRoot} {...form.register('documentRoot')} />
                </Field>
              )}
              {w.type === 'PHP' && (
                <Field id="phpVersion" label="PHP sürümü">
                  <Select id="phpVersion" {...form.register('phpVersion')}>
                    {!php.some((p) => p.version === w.phpVersion) && w.phpVersion && <option value={w.phpVersion}>PHP {w.phpVersion} (kurulu değil)</option>}
                    {php.map((p) => (
                      <option key={p.version} value={p.version}>
                        PHP {p.version}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {isApp && (
                <Field id="runtimeId" label={w.type === 'NODE' ? 'Node.js sürümü' : 'Python sürümü'}>
                  <Select id="runtimeId" {...form.register('runtimeId')}>
                    {!rts.some((r) => r.id === w.application!.runtimeId) && <option value={w.application!.runtimeId}>{w.application!.runtimeId} (bulunamadı)</option>}
                    {rts.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {!isApp && (
                <Field id="nodeRuntime" label="Derleme için Node.js">
                  <Select id="nodeRuntime" {...form.register('nodeRuntime')}>
                    <option value="">Kullanma</option>
                    {nodeRts.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>

            {isApp && (
              <Field
                id="startCommand"
                label="Başlatma komutu"
                error={errors.startCommand?.message}
                hint="Uygulama $PORT ortam değişkenindeki portu 127.0.0.1 üzerinde dinlemeli."
              >
                <Input id="startCommand" className="font-mono" aria-invalid={!!errors.startCommand} {...form.register('startCommand')} />
              </Field>
            )}

            {w.type === 'STATIC' && <Check label="Tek sayfa uygulaması (SPA)" hint="Bulunamayan adresler index.html'e yönlendirilir." {...form.register('spa')} />}
            {w.type === 'PHP' && <Check label="Laravel projesi" hint="İşaretlenince document root proje dizinindeki public klasörü olur." {...form.register('laravel')} />}

            {w.type === 'PHP' && (
              <fieldset className="space-y-3 rounded-md border p-3">
                <legend className="px-1 text-xs font-medium text-muted-foreground">PHP ayarları</legend>
                <div className="grid gap-3 sm:grid-cols-4">
                  <Field id="memoryLimitMb" label="memory_limit (MB)" error={errors.memoryLimitMb?.message}>
                    <Input id="memoryLimitMb" type="number" {...form.register('memoryLimitMb')} />
                  </Field>
                  <Field id="uploadMaxMb" label="upload_max (MB)" error={errors.uploadMaxMb?.message}>
                    <Input id="uploadMaxMb" type="number" {...form.register('uploadMaxMb')} />
                  </Field>
                  <Field id="maxExecutionTime" label="max_execution_time (sn)" error={errors.maxExecutionTime?.message}>
                    <Input id="maxExecutionTime" type="number" {...form.register('maxExecutionTime')} />
                  </Field>
                  <Field id="maxChildren" label="PHP-FPM süreç sayısı" error={errors.maxChildren?.message}>
                    <Input id="maxChildren" type="number" {...form.register('maxChildren')} />
                  </Field>
                </div>
                <Check label="Hataları ekranda göster (display_errors)" hint="Yalnızca geliştirme sırasında açın." {...form.register('displayErrors')} />
              </fieldset>
            )}

            <Field
              id="buildCommands"
              label="Derleme komutları"
              error={errors.buildCommands?.message}
              hint="Her satır ayrı bir komut; Dağıt sırasında bağımlılık kurulumundan sonra çalışır."
            >
              <Textarea id="buildCommands" rows={3} className="font-mono text-xs" aria-invalid={!!errors.buildCommands} {...form.register('buildCommands')} />
            </Field>
            <Check
              label="Bağımlılıkları otomatik kur"
              hint="composer.json, package.json veya requirements.txt bulunursa Dağıt sırasında kurulur."
              {...form.register('installDeps')}
            />

            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={!isDirty || save.isPending} onClick={() => form.reset(initial)}>
                Değişiklikleri geri al
              </Button>
              <Button type="submit" disabled={!isDirty} loading={save.isPending}>
                Kaydet ve uygula
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <DangerZone w={w} />
    </div>
  );
}

function DangerZone({ w }: { w: WebsiteItem }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const remove = useWebsiteAction(
    () => api(`/websites/${w.id}`, { method: 'DELETE' }),
    'Web sitesi yapılandırması kaldırıldı. Alan adı static site olarak yayında kalıyor.',
    { deletes: w.id },
  );
  return (
    <Card className="border-danger/30">
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>Web sitesi yapılandırmasını kaldır</CardTitle>
          <CardDescription>
            {w.application ? 'Uygulama durdurulur ve systemd servisi silinir. ' : ''}
            {w.type === 'PHP' ? 'PHP-FPM havuzu silinir. ' : ''}
            Dosyalar silinmez; alan adı static site olarak yayında kalır.
          </CardDescription>
        </div>
        <Button variant="danger-outline" size="sm" onClick={() => setOpen(true)}>
          <Trash2 />
          Kaldır
        </Button>
      </CardHeader>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`${w.displayName} web sitesi kaldırılsın mı?`}
        description="Dağıtım geçmişi, ortam değişkenleri ve Git bağlantısı silinir. Bu işlem için parolanız istenebilir."
        confirmLabel="Kaldır"
        confirmText={w.hostname}
        loading={remove.isPending}
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => router.push('/websites') })}
      />
    </Card>
  );
}

function Item({ label, value, copy, mono }: { label: string; value?: string; copy?: string; mono?: boolean }) {
  const text = value ?? copy ?? '';
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`flex items-center gap-1 ${mono ? 'font-mono text-xs' : ''}`}>
        <span className="truncate" title={text}>
          {text}
        </span>
        {copy && <CopyButton value={copy} />}
      </dd>
    </div>
  );
}

function Field({ id, label, error, hint, children }: { id: string; label: string; error?: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? <FieldError message={error} /> : hint ? <FieldHint>{hint}</FieldHint> : null}
    </div>
  );
}

function Check({ label, hint, ...props }: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="flex items-start gap-2 text-[13px]">
      <Checkbox className="mt-0.5" {...props} />
      <span>
        {label}
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}
