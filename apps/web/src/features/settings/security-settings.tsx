'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useSettings } from '@/hooks/use-settings';
import { api, errorMessage } from '@/lib/api';
import { SettingsSection } from './section';

export function SecuritySettings() {
  const settings = useSettings();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  useEffect(() => {
    if (settings.data) setText(settings.data.security.ipAllowlist.join('\n'));
  }, [settings.data]);

  const save = useMutation({
    mutationFn: (entries: string[]) => api<{ ipAllowlist: string[] }>('/settings/security/ip-allowlist', { method: 'PUT', body: { entries } }),
    onSuccess: () => {
      toast.success('IP erişim listesi kaydedildi.');
      void qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  if (settings.isError) return <ErrorState message={errorMessage(settings.error)} onRetry={() => void settings.refetch()} />;
  if (!settings.data) return <Skeleton className="h-48 w-full" />;

  const entries = text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <>
      <SettingsSection
        title="IP erişim kısıtlaması"
        description="Liste boşsa panele her IP adresinden erişilebilir. Doluysa yalnızca bu adres ve ağlardan erişilir."
        footer={
          <>
            <span className="mr-auto text-xs text-muted-foreground">Kaydetmek için parola doğrulaması istenebilir.</span>
            <Button onClick={() => save.mutate(entries)} loading={save.isPending}>
              Kaydet
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor="ip-allowlist">İzin verilen IP / CIDR (satır başına bir tane)</Label>
          <Textarea
            id="ip-allowlist"
            className="min-h-32 font-mono"
            spellCheck={false}
            placeholder={'203.0.113.10\n10.0.0.0/8\n2001:db8::/32'}
            value={text}
            aria-invalid={save.isError}
            onChange={(e) => setText(e.target.value)}
          />
          {save.isError ? (
            <FieldError message={errorMessage(save.error)} />
          ) : (
            <FieldHint>
              Şu anki IP adresiniz: <span className="font-mono text-foreground">{settings.data.security.currentIp}</span>. Kendinizi kilitlememeniz için
              bu adresi kapsamayan liste kaydedilmez.
            </FieldHint>
          )}
        </div>
      </SettingsSection>

      <SettingsSection title="Uygulanan korumalar" description="Bu korumalar her zaman etkindir.">
        <ul className="space-y-2 text-[13px]">
          {[
            'Parolalar Argon2id ile saklanır; 5 hatalı denemede hesap 15 dakika kilitlenir.',
            'Giriş uç noktasında IP başına dakikada 10 istek sınırı.',
            'Oturum çerezleri HttpOnly ve SameSite=Strict; 2 saat hareketsizlikte oturum kapanır.',
            'Durum değiştiren her istekte CSRF token doğrulaması.',
            'Sunucuyu yeniden başlatma gibi kritik işlemlerde parola ile yeniden doğrulama.',
            'Tüm işlemler audit log’a kaydedilir (Loglar sayfası).',
          ].map((t) => (
            <li key={t} className="flex gap-2">
              <ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              {t}
            </li>
          ))}
        </ul>
      </SettingsSection>
    </>
  );
}
