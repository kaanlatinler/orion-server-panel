'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useSettings } from '@/hooks/use-settings';
import { api, errorMessage } from '@/lib/api';
import type { PanelSettings } from '@/lib/types';
import { SettingsSection } from './section';

const schema = z.object({
  panelUrl: z.union([z.literal(''), z.string().url('Geçerli bir URL girin (https://…).')]),
  serverHostname: z.union([z.literal(''), z.string().regex(/^[a-z0-9.-]{1,253}$/i, 'Geçerli bir hostname girin.')]),
  defaultSiteRoot: z.string().regex(/^\/(?:[a-zA-Z0-9._-]+\/?)+$/, 'Mutlak ve güvenli bir dizin yolu girin.'),
  defaultPhpVersion: z.string().regex(/^\d\.\d$/, 'Örn. 8.3'),
  defaultNodeVersion: z.string().regex(/^\d{2}$/, 'Örn. 22'),
  publicIpv4: z.union([z.literal(''), z.string().ip({ version: 'v4', message: 'Geçerli bir IPv4 adresi girin.' })]),
  publicIpv6: z.union([z.literal(''), z.string().ip({ version: 'v6', message: 'Geçerli bir IPv6 adresi girin.' })]),
});
type Form = z.infer<typeof schema>;

const FIELDS: Array<{ name: keyof Form; label: string; hint: string; mono?: boolean; placeholder?: string }> = [
  { name: 'panelUrl', label: 'Panel URL adresi', hint: 'Panelin dışarıdan erişilen adresi.', placeholder: 'https://panel.ornek.com' },
  { name: 'serverHostname', label: 'Sunucu hostname', hint: 'Bilgi amaçlıdır; sistem hostname’i değiştirilmez.', mono: true },
  { name: 'defaultSiteRoot', label: 'Varsayılan site dizini', hint: 'Yeni sitelerin oluşturulacağı kök dizin.', mono: true },
  { name: 'defaultPhpVersion', label: 'Varsayılan PHP sürümü', hint: 'Yeni PHP siteleri için.', mono: true },
  { name: 'defaultNodeVersion', label: 'Varsayılan Node.js sürümü', hint: 'Yeni Node.js uygulamaları için (ana sürüm).', mono: true },
  { name: 'publicIpv4', label: 'Genel IPv4 adresi', hint: 'Boş bırakılırsa otomatik algılanır. DNS kayıtlarında gösterilir.', mono: true, placeholder: 'Otomatik' },
  { name: 'publicIpv6', label: 'Genel IPv6 adresi', hint: 'Boş bırakılırsa otomatik algılanır (varsa).', mono: true, placeholder: 'Otomatik' },
];

export function GeneralSettings() {
  const settings = useSettings();
  const qc = useQueryClient();
  const form = useForm<Form>({ resolver: zodResolver(schema) });
  useEffect(() => {
    if (settings.data) form.reset(settings.data.general);
  }, [settings.data, form]);

  const save = useMutation({
    mutationFn: (v: Form) => api<PanelSettings['general']>('/settings/general', { method: 'PUT', body: v }),
    onSuccess: () => {
      toast.success('Ayarlar kaydedildi.');
      void qc.invalidateQueries({ queryKey: ['settings'] });
      void qc.invalidateQueries({ queryKey: ['hosting-addresses'] });
      void qc.invalidateQueries({ queryKey: ['dns'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (settings.isError) return <ErrorState message={errorMessage(settings.error)} onRetry={() => void settings.refetch()} />;
  if (!settings.data) return <Skeleton className="h-64 w-full" />;
  const { errors, isDirty } = form.formState;

  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <SettingsSection
        title="Panel ve varsayılanlar"
        description="Yeni site ve uygulamalar oluşturulurken kullanılan varsayılan değerler."
        footer={
          <Button type="submit" disabled={!isDirty} loading={save.isPending}>
            Kaydet
          </Button>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {FIELDS.map((f) => (
            <div key={f.name} className="space-y-1.5">
              <Label htmlFor={f.name}>{f.label}</Label>
              <Input id={f.name} className={f.mono ? 'font-mono' : ''} placeholder={f.placeholder} aria-invalid={!!errors[f.name]} {...form.register(f.name)} />
              {errors[f.name] ? <FieldError message={errors[f.name]?.message} /> : <FieldHint>{f.hint}</FieldHint>}
            </div>
          ))}
        </div>
      </SettingsSection>
    </form>
  );
}
