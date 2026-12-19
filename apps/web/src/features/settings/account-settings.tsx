'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Monitor } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import type { SessionItem } from '@/lib/types';
import { formatDateTime, formatRelative } from '@/lib/utils';
import { SettingsSection } from './section';

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Mevcut parola gerekli.'),
    newPassword: z
      .string()
      .min(12, 'Parola en az 12 karakter olmalı.')
      .max(128)
      .refine((v) => /[A-Za-zÇĞİÖŞÜçğıöşü]/.test(v) && /\d/.test(v), 'En az bir harf ve bir rakam içermeli.'),
    confirm: z.string(),
  })
  .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], message: 'Parolalar eşleşmiyor.' });
type PasswordForm = z.infer<typeof passwordSchema>;

function describeAgent(ua: string): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Tarayıcı';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join(' · ') || ua.slice(0, 40) || 'Bilinmiyor';
}

export function AccountSettings() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<{ items: SessionItem[] }>('/auth/sessions') });

  const form = useForm<PasswordForm>({ resolver: zodResolver(passwordSchema), defaultValues: { currentPassword: '', newPassword: '', confirm: '' } });
  const changePassword = useMutation({
    mutationFn: (v: PasswordForm) =>
      api<{ revokedSessions: number }>('/auth/password', { method: 'POST', body: { currentPassword: v.currentPassword, newPassword: v.newPassword } }),
    onSuccess: (r) => {
      toast.success(`Parola değiştirildi.${r.revokedSessions > 0 ? ` ${r.revokedSessions} diğer oturum kapatıldı.` : ''}`);
      form.reset();
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (err) => form.setError('currentPassword', { message: errorMessage(err) }),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Oturum sonlandırıldı.');
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const { errors } = form.formState;

  return (
    <>
      <SettingsSection title="Yönetici hesabı" description="Panelin tek yönetici hesabı.">
        <dl className="grid grid-cols-[140px_1fr] gap-y-2 text-[13px]">
          <dt className="text-muted-foreground">Kullanıcı adı</dt>
          <dd className="font-mono">{me?.user.username}</dd>
          <dt className="text-muted-foreground">Son giriş</dt>
          <dd>
            {formatDateTime(me?.user.lastLoginAt)} <span className="font-mono text-muted-foreground">{me?.user.lastLoginIp}</span>
          </dd>
          <dt className="text-muted-foreground">Parola değişimi</dt>
          <dd>{formatDateTime(me?.user.passwordChangedAt)}</dd>
        </dl>
      </SettingsSection>

      <form onSubmit={form.handleSubmit((v) => changePassword.mutate(v))} noValidate>
        <SettingsSection
          title="Parola değiştir"
          description="Parola değiştiğinde bu oturum dışındaki tüm oturumlar kapatılır."
          footer={
            <Button type="submit" loading={changePassword.isPending}>
              Parolayı güncelle
            </Button>
          }
        >
          <div className="grid max-w-sm gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="currentPassword">Mevcut parola</Label>
              <Input id="currentPassword" type="password" autoComplete="current-password" aria-invalid={!!errors.currentPassword} {...form.register('currentPassword')} />
              <FieldError message={errors.currentPassword?.message} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="newPassword">Yeni parola</Label>
              <Input id="newPassword" type="password" autoComplete="new-password" aria-invalid={!!errors.newPassword} {...form.register('newPassword')} />
              {errors.newPassword ? <FieldError message={errors.newPassword.message} /> : <FieldHint>En az 12 karakter; harf ve rakam içermeli.</FieldHint>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm">Yeni parola (tekrar)</Label>
              <Input id="confirm" type="password" autoComplete="new-password" aria-invalid={!!errors.confirm} {...form.register('confirm')} />
              <FieldError message={errors.confirm?.message} />
            </div>
          </div>
        </SettingsSection>
      </form>

      <SettingsSection title="Aktif oturumlar" description="Hesabınızla açık olan oturumlar. Tanımadığınız bir oturumu hemen sonlandırın.">
        {!sessions.data ? (
          <Skeleton className="h-16 w-full" />
        ) : (
          <ul className="-my-2 divide-y">
            {sessions.data.items.map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-2.5">
                <Monitor className="size-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[13px]">
                    {describeAgent(s.userAgent)}
                    {s.current && <Badge tone="info">Bu oturum</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <span className="font-mono">{s.ip}</span> · son etkinlik {formatRelative(s.lastSeenAt)} · açılış {formatDateTime(s.createdAt)}
                  </div>
                </div>
                {!s.current && (
                  <Button variant="secondary" size="sm" onClick={() => revoke.mutate(s.id)} loading={revoke.isPending && revoke.variables === s.id}>
                    Sonlandır
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </>
  );
}
