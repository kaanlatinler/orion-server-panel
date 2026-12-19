'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useSettings } from '@/hooks/use-settings';
import { api, errorMessage } from '@/lib/api';
import type { SslSettings as SslSettingsType } from '@/lib/types';
import { SettingsSection } from './section';

const schema = z.object({
  email: z.union([z.literal(''), z.string().trim().email('Geçerli bir e-posta adresi girin.')]),
  staging: z.boolean(),
  autoRenew: z.boolean(),
});
type Form = z.infer<typeof schema>;

export function SslSettings() {
  const settings = useSettings();
  const qc = useQueryClient();
  const form = useForm<Form>({ resolver: zodResolver(schema) });
  useEffect(() => {
    if (settings.data) form.reset(settings.data.ssl);
  }, [settings.data, form]);

  const save = useMutation({
    mutationFn: (v: Form) => api<SslSettingsType>('/settings/ssl', { method: 'PUT', body: v }),
    onSuccess: () => {
      toast.success('SSL ayarları kaydedildi.');
      void qc.invalidateQueries({ queryKey: ['settings'] });
      void qc.invalidateQueries({ queryKey: ['ssl'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (settings.isError) return <ErrorState message={errorMessage(settings.error)} onRetry={() => void settings.refetch()} />;
  if (!settings.data) return <Skeleton className="h-64 w-full" />;
  const { errors, isDirty } = form.formState;

  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <SettingsSection
        title="Let's Encrypt"
        description="Sertifika oluşturma ve yenileme ayarları. Değişiklikler yeni işlemlerde geçerli olur."
        footer={
          <Button type="submit" disabled={!isDirty} loading={save.isPending}>
            Kaydet
          </Button>
        }
      >
        <div className="space-y-5">
          <div className="max-w-md space-y-1.5">
            <Label htmlFor="ssl-email">Bildirim e-postası</Label>
            <Input id="ssl-email" type="email" placeholder="admin@ornek.com" aria-invalid={!!errors.email} {...form.register('email')} />
            {errors.email ? (
              <FieldError message={errors.email.message} />
            ) : (
              <FieldHint>Let&apos;s Encrypt hesabı için zorunlu. Süre dolumu ve önemli duyurular bu adrese gönderilir.</FieldHint>
            )}
          </div>
          <Row title="Otomatik yenileme" description="Yeni sertifikalarda varsayılan olarak açık olur. Panel 6 saatte bir sertifikaları kontrol eder, bitişe 30 gün kala yeniler.">
            <Controller control={form.control} name="autoRenew" render={({ field }) => <Switch checked={!!field.value} onCheckedChange={field.onChange} aria-label="Otomatik yenileme" />} />
          </Row>
          <Row
            title="Test (staging) modu"
            description="Let's Encrypt test ortamını kullanır. Sertifikalar tarayıcıda güvenilir görünmez ama oran limitine takılmadan deneme yapabilirsiniz."
          >
            <Controller control={form.control} name="staging" render={({ field }) => <Switch checked={!!field.value} onCheckedChange={field.onChange} aria-label="Test modu" />} />
          </Row>
        </div>
      </SettingsSection>
    </form>
  );
}

function Row({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="text-[13px] font-medium">{title}</div>
        <div className="max-w-xl text-xs text-muted-foreground">{description}</div>
      </div>
      {children}
    </div>
  );
}
