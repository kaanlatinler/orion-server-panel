'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { FolderTree, Globe } from 'lucide-react';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import type { DomainItem, SiteBase, SiteKind } from '@/lib/types';
import { ToggleRow } from './ssl-card';
import { sitePath, useSiteAction } from './queries';

export const docRootSchema = z
  .string()
  .trim()
  .min(1, 'Document root gerekli (ör. public_html).')
  .max(255)
  .regex(/^[A-Za-z0-9._\/-]*$/, 'Yalnızca harf, rakam, nokta, tire, alt çizgi ve / kullanılabilir.')
  .refine((v) => !v.split('/').includes('..'), 'Üst dizine (..) çıkılamaz.');

const schema = z.object({ documentRoot: docRootSchema });

export function SiteSettingsCard({ kind, site }: { kind: SiteKind; site: SiteBase }) {
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { documentRoot: site.relativeDocumentRoot } });
  useEffect(() => form.reset({ documentRoot: site.relativeDocumentRoot }), [site.relativeDocumentRoot, form]);
  const patch = useSiteAction((body: Record<string, unknown>) => api(sitePath(kind, site.id), { method: 'PATCH', body }), 'Yapılandırma güncellendi ve Nginx yeniden yüklendi.');
  const domain = kind === 'domain' ? (site as DomainItem) : null;
  const { errors, isDirty } = form.formState;

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>Site yapılandırması</CardTitle>
          <CardDescription>Değişiklikler Nginx yapılandırmasına yazılır, test edilir ve hata yoksa uygulanır. Hata olursa eski yapılandırma korunur.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid gap-3 text-[13px] sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Site kök dizini</dt>
            <dd className="font-mono text-xs">{site.rootPath}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Yayınlanan dizin (document root)</dt>
            <dd className="font-mono text-xs">{site.documentRoot}</dd>
          </div>
        </dl>
        <form
          className="flex flex-wrap items-start gap-2"
          noValidate
          onSubmit={form.handleSubmit((v) => patch.mutate({ documentRoot: v.documentRoot }))}
        >
          <div className="min-w-64 flex-1 space-y-1.5">
            <Label htmlFor="documentRoot" className="flex items-center gap-1.5">
              <FolderTree className="size-3.5" /> Document root
            </Label>
            <div className="flex items-center rounded-md border bg-background focus-within:ring-2 focus-within:ring-ring/40">
              <span className="shrink-0 whitespace-nowrap pl-2.5 font-mono text-xs text-muted-foreground">{site.rootPath}/</span>
              <Input id="documentRoot" className="border-0 font-mono focus-visible:ring-0" placeholder="public_html" aria-invalid={!!errors.documentRoot} {...form.register('documentRoot')} />
            </div>
            {errors.documentRoot ? (
              <FieldError message={errors.documentRoot.message} />
            ) : (
              <FieldHint>Site kök dizinine göre. Laravel için ör. public_html/public. Dizin yoksa oluşturulur.</FieldHint>
            )}
          </div>
          <Button type="submit" className="mt-6" variant="secondary" disabled={!isDirty} loading={patch.isPending}>
            Kaydet
          </Button>
        </form>
        {domain && (
          <div className="rounded-md border">
            <ToggleRow
              icon={Globe}
              title={`www.${domain.hostname} adresini de yayınla`}
              description="Açıkken www adresi de bu siteye bağlanır. SSL varsa sertifikayı yeniden oluşturmanız gerekebilir."
              checked={domain.withWww}
              disabled={patch.isPending}
              onChange={(v) => patch.mutate({ withWww: v })}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
