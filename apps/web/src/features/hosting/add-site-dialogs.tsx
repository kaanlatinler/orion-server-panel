'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Checkbox, Select } from '@/components/ui/switch';
import { api } from '@/lib/api';
import type { DomainItem, SubdomainItem } from '@/lib/types';
import { useExternalSites } from './external-sites';
import { useDomains, useSiteAction } from './queries';
import { docRootSchema } from './site-settings-card';

const HOST = /^(?=.{1,253}$)(?:(?!-)[a-z0-9\u00c0-\uffff-]{1,63}(?<!-)\.)+(?:[a-z\u00c0-\uffff]{2,63}|xn--[a-z0-9-]{2,59})$/i;
const LABEL = /^(?!-)[a-z0-9\u00c0-\uffff-]{1,63}(?<!-)$/i;

const domainSchema = z.object({
  name: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => v.replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .pipe(z.string().regex(HOST, 'Geçerli bir alan adı girin (ör. ornek.com.tr).')),
  withWww: z.boolean(),
  documentRoot: docRootSchema,
});

export function AddDomainDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const form = useForm<z.input<typeof domainSchema>, unknown, z.output<typeof domainSchema>>({
    resolver: zodResolver(domainSchema),
    defaultValues: { name: '', withWww: true, documentRoot: 'public_html' },
  });
  useEffect(() => {
    if (!open) form.reset();
  }, [open, form]);
  const create = useSiteAction(
    (v: z.output<typeof domainSchema>) => api<DomainItem>('/domains', { method: 'POST', body: v }),
    (d) => `${d.hostname} eklendi ve Nginx üzerinde yayında.`,
  );
  const { errors } = form.formState;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form noValidate onSubmit={form.handleSubmit((v) => create.mutate(v, { onSuccess: (d) => router.push(`/domains/${d.id}`) }))}>
          <DialogHeader>
            <DialogTitle>Alan adı ekle</DialogTitle>
            <DialogDescription>Site dizini ve Nginx yapılandırması otomatik oluşturulur, test edilir ve yayına alınır.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-1.5">
              <Label htmlFor="name">Alan adı</Label>
              <Input id="name" autoFocus className="font-mono" placeholder="oriondevelopment.com.tr" autoComplete="off" spellCheck={false} aria-invalid={!!errors.name} {...form.register('name')} />
              {errors.name ? <FieldError message={errors.name.message} /> : <FieldHint>www olmadan yazın. Türkçe karakterli alan adları desteklenir.</FieldHint>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="documentRoot">Document root</Label>
              <Input id="documentRoot" className="font-mono" aria-invalid={!!errors.documentRoot} {...form.register('documentRoot')} />
              {errors.documentRoot ? <FieldError message={errors.documentRoot.message} /> : <FieldHint>Site kök dizinine göre yayınlanacak klasör.</FieldHint>}
            </div>
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox {...form.register('withWww')} />
              www adresini de bu siteye bağla
            </label>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Vazgeç
            </Button>
            <Button type="submit" loading={create.isPending}>
              Alan adını ekle
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const subSchema = z.object({
  domainId: z.string().min(1, 'Bir alan adı seçin.'),
  label: z.string().trim().toLowerCase().regex(LABEL, 'Yalnızca harf, rakam ve tire kullanın (ör. api).'),
  documentRoot: docRootSchema,
});

export function AddSubdomainDialog({
  open,
  onOpenChange,
  fixedDomain,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  fixedDomain?: { id: string; hostname: string };
}) {
  const router = useRouter();
  const domains = useDomains();
  const form = useForm<z.infer<typeof subSchema>>({
    resolver: zodResolver(subSchema),
    defaultValues: { domainId: fixedDomain?.id ?? '', label: '', documentRoot: 'public_html' },
  });
  useEffect(() => {
    if (!open) form.reset({ domainId: fixedDomain?.id ?? '', label: '', documentRoot: 'public_html' });
  }, [open, form, fixedDomain?.id]);
  const create = useSiteAction(
    (v: z.infer<typeof subSchema>) => {
      const { domainId, ...rest } = v;
      const body = domainId.startsWith('ext:') ? { ...rest, parent: domainId.slice(4) } : v;
      return api<SubdomainItem | DomainItem>('/subdomains', { method: 'POST', body });
    },
    (s) => `${s.hostname} oluşturuldu ve yayında.`,
  );
  const { errors } = form.formState;
  const domainId = form.watch('domainId');
  const label = form.watch('label');
  const parent = fixedDomain?.hostname ?? (domainId.startsWith('ext:') ? domainId.slice(4) : domains.data?.find((d) => d.id === domainId)?.hostname);
  const external = useExternalSites();
  const own = domains.data ?? [];
  const options = [
    ...own.map((d) => ({ id: d.id, displayName: d.displayName })),
    // Panel dışında kurulmuş alan adlarının altına da eklenebilir; üst siteye dokunulmaz.
    ...[...new Set((external.data ?? []).map((s) => s.domain))].filter((n) => n.includes('.') && !own.some((d) => d.hostname === n)).map((n) => ({ id: `ext:${n}`, displayName: `${n} (panel dışı)` })),
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form noValidate onSubmit={form.handleSubmit((v) => create.mutate(v, { onSuccess: (s) => router.push('label' in s ? `/subdomains/${s.id}` : `/domains/${s.id}`) }))}>
          <DialogHeader>
            <DialogTitle>Alt alan adı ekle</DialogTitle>
            <DialogDescription>Ayrı site dizini ve ayrı Nginx yapılandırması oluşturulur.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {!fixedDomain && (
              <div className="space-y-1.5">
                <Label htmlFor="domainId">Alan adı</Label>
                <Select id="domainId" aria-invalid={!!errors.domainId} {...form.register('domainId')} disabled={options.length === 0}>
                  <option value="">{domains.isPending ? 'Yükleniyor…' : options.length ? 'Seçin' : 'Önce bir alan adı ekleyin'}</option>
                  {options.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.displayName}
                    </option>
                  ))}
                </Select>
                <FieldError message={errors.domainId?.message} />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="label">Alt alan adı</Label>
              <div className="flex items-center rounded-md border bg-background focus-within:ring-2 focus-within:ring-ring/40">
                <Input id="label" autoFocus className="border-0 font-mono focus-visible:ring-0" placeholder="api" autoComplete="off" spellCheck={false} aria-invalid={!!errors.label} {...form.register('label')} />
                <span className="pr-2.5 font-mono text-xs text-muted-foreground">.{parent ?? 'alanadi.com'}</span>
              </div>
              {errors.label ? <FieldError message={errors.label.message} /> : <FieldHint>{label && parent ? `${label.toLowerCase()}.${parent}` : 'Örn. api, admin, test, panel'}</FieldHint>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sub-docroot">Document root</Label>
              <Input id="sub-docroot" className="font-mono" aria-invalid={!!errors.documentRoot} {...form.register('documentRoot')} />
              <FieldError message={errors.documentRoot?.message} />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Vazgeç
            </Button>
            <Button type="submit" loading={create.isPending}>
              Alt alan adını ekle
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
