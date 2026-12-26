'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, Switch } from '@/components/ui/switch';
import { useSettings } from '@/hooks/use-settings';
import { api, errorMessage } from '@/lib/api';
import type { BackupSettings as BackupSettingsType } from '@/lib/types';
import { SettingsSection } from './section';

export function BackupSettings() {
  const settings = useSettings();
  const qc = useQueryClient();
  const form = useForm<BackupSettingsType>();
  useEffect(() => {
    if (settings.data) form.reset(settings.data.backup);
  }, [settings.data, form]);

  const save = useMutation({
    mutationFn: (v: BackupSettingsType) =>
      api<BackupSettingsType>('/settings/backup', { method: 'PUT', body: { ...v, retention: Number(v.retention), scheduleHour: Number(v.scheduleHour) } }),
    onSuccess: () => {
      toast.success('Yedekleme ayarları kaydedildi.');
      void qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (settings.isError) return <ErrorState message={errorMessage(settings.error)} onRetry={() => void settings.refetch()} />;
  if (!settings.data) return <Skeleton className="h-64 w-full" />;
  const enabled = form.watch('scheduleEnabled');

  return (
    <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate>
      <SettingsSection
        title="Yedekleme"
        description="Yedekler sunucuda yalnızca root'un erişebildiği /var/backups/orion/backups dizininde tutulur."
        footer={
          <Button type="submit" disabled={!form.formState.isDirty} loading={save.isPending}>
            Kaydet
          </Button>
        }
      >
        <div className="space-y-5">
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="b-retention">Saklanacak yedek sayısı</Label>
            <Input id="b-retention" type="number" min={1} max={100} {...form.register('retention', { valueAsNumber: true })} />
            <FieldHint>Her site ve veritabanı için en yeni bu kadar yedek tutulur; eskiler otomatik silinir. Geri yükleme öncesi alınan güvenlik yedeklerinden son 3 tanesi ayrıca saklanır.</FieldHint>
          </div>
          <Row title="Otomatik günlük yedek" description="Her gün seçilen saatte (sunucu saati) aşağıda seçilen her şeyin yedeği alınır.">
            <Controller control={form.control} name="scheduleEnabled" render={({ field }) => <Switch checked={!!field.value} onCheckedChange={field.onChange} aria-label="Otomatik günlük yedek" />} />
          </Row>
          {enabled && (
            <div className="space-y-4 border-l pl-4">
              <div className="max-w-xs space-y-1.5">
                <Label htmlFor="b-hour">Saat</Label>
                <Select id="b-hour" {...form.register('scheduleHour', { valueAsNumber: true })}>
                  {Array.from({ length: 24 }, (_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, '0')}:00
                    </option>
                  ))}
                </Select>
              </div>
              <Row title="Site dosyaları" description="Her site dizini (loglar hariç).">
                <Controller control={form.control} name="includeSites" render={({ field }) => <Switch checked={!!field.value} onCheckedChange={field.onChange} aria-label="Site dosyaları" />} />
              </Row>
              <Row title="Veritabanları" description="Sunucudaki tüm MySQL, MariaDB ve PostgreSQL veritabanları (sistem veritabanları hariç).">
                <Controller control={form.control} name="includeDatabases" render={({ field }) => <Switch checked={!!field.value} onCheckedChange={field.onChange} aria-label="Veritabanları" />} />
              </Row>
              <Row title="Panel dışında kurulmuş siteler" description="Nginx'te bulunan, panelden eklenmemiş sitelerin dizinleri.">
                <Controller control={form.control} name="includeExternal" render={({ field }) => <Switch checked={!!field.value} onCheckedChange={field.onChange} aria-label="Panel dışında kurulmuş siteler" />} />
              </Row>
              <Row title="Sunucu yapılandırması" description="Nginx, SSL sertifikaları, PHP, veritabanı ayarları, servisler ve zamanlanmış görevler.">
                <Controller control={form.control} name="includeConfig" render={({ field }) => <Switch checked={!!field.value} onCheckedChange={field.onChange} aria-label="Sunucu yapılandırması" />} />
              </Row>
            </div>
          )}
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
