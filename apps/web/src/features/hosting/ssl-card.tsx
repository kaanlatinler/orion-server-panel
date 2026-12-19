'use client';
import { Lock, LockOpen, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { useSettings } from '@/hooks/use-settings';
import { api } from '@/lib/api';
import type { CertificateInfo, SiteBase, SiteKind } from '@/lib/types';
import { SslBadge, daysLeft } from './badges';
import { Notice } from './dns-card';
import { formatDate, formatDateTime } from './format';
import { sitePath, useSiteAction } from './queries';

export function SslCard({ kind, site }: { kind: SiteKind; site: SiteBase }) {
  const settings = useSettings();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const base = `/ssl/${kind}/${site.id}`;
  const cert = site.certificate;
  const hasCert = !!cert && cert.status !== 'FAILED' && !!cert.expiresAt;
  const email = settings.data?.ssl.email ?? '';
  const staging = settings.data?.ssl.staging ?? false;

  const issue = useSiteAction(() => api<CertificateInfo>(`${base}/issue`, { method: 'POST' }), 'SSL sertifikası oluşturuldu, HTTPS etkin.');
  const renew = useSiteAction(() => api<CertificateInfo>(`${base}/renew`, { method: 'POST' }), 'SSL sertifikası yenilendi.');
  const remove = useSiteAction(() => api(`${base}`, { method: 'DELETE' }), 'SSL sertifikası silindi, site yalnızca HTTP üzerinden yayında.');
  const autoRenew = useSiteAction((v: boolean) => api(`${base}/auto-renew`, { method: 'PUT', body: { autoRenew: v } }), 'Otomatik yenileme ayarı kaydedildi.');
  const patch = useSiteAction((body: { forceHttps?: boolean; hsts?: boolean }) => api(sitePath(kind, site.id), { method: 'PATCH', body }), 'HTTPS ayarı uygulandı.');
  const busy = issue.isPending || renew.isPending || remove.isPending;
  const left = daysLeft(cert?.expiresAt ?? null);

  return (
    <Card id="ssl" className="scroll-mt-6">
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            SSL sertifikası <SslBadge status={site.sslStatus} staging={cert?.staging} />
          </CardTitle>
          <CardDescription>Let&apos;s Encrypt ile ücretsiz sertifika. Oluşturmadan önce DNS ve HTTP doğrulaması yapılır.</CardDescription>
        </div>
        <div className="flex shrink-0 gap-2">
          {hasCert ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => renew.mutate()} loading={renew.isPending} disabled={busy}>
                <RefreshCw />
                Yenile
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)} disabled={busy} aria-label="SSL sertifikasını sil">
                <Trash2 />
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => issue.mutate()} loading={issue.isPending} disabled={busy || !email || site.status === 'DISABLED'}>
              <ShieldCheck />
              SSL oluştur
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!email && settings.data && (
          <Notice>
            SSL oluşturmak için Let&apos;s Encrypt bildirim e-postası gerekli.{' '}
            <Link href="/settings?tab=ssl" className="font-medium text-foreground underline underline-offset-2">
              SSL ayarlarına git
            </Link>
          </Notice>
        )}
        {!hasCert && staging && email && (
          <Notice>Test (staging) modu açık: oluşturulacak sertifika tarayıcılarda güvenilir görünmez. Gerçek sertifika için SSL ayarlarından test modunu kapatın.</Notice>
        )}
        {site.status === 'DISABLED' && !hasCert && <Notice>Site devre dışıyken SSL oluşturulamaz.</Notice>}
        {issue.isPending && <Notice>DNS ve HTTP doğrulaması yapılıyor, ardından sertifika alınıyor. Bu işlem bir dakika kadar sürebilir.</Notice>}
        {cert?.lastError && !busy && (
          <Notice tone="danger">
            <span className="font-medium text-foreground">Son işlem başarısız: </span>
            {cert.lastError}
          </Notice>
        )}
        {hasCert && cert && (
          <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-3">
            <Field label="Kapsanan adlar" value={<span className="font-mono text-xs">{cert.names.join(', ')}</span>} />
            <Field label="Sağlayıcı" value={cert.issuer ?? '—'} />
            <Field
              label="Bitiş tarihi"
              value={
                <>
                  {formatDate(cert.expiresAt)}
                  {left !== null && <span className={left <= 14 ? 'ml-1.5 text-warning' : 'ml-1.5 text-muted-foreground'}>({left >= 0 ? `${left} gün kaldı` : 'süresi doldu'})</span>}
                </>
              }
            />
            <Field label="Oluşturulma" value={formatDate(cert.issuedAt)} />
            <Field label="Son kontrol" value={formatDateTime(cert.lastCheckedAt)} />
          </dl>
        )}
        {hasCert && cert && (
          <div className="divide-y rounded-md border">
            <ToggleRow
              icon={RefreshCw}
              title="Otomatik yenileme"
              description="Bitişe 30 gün kala sertifika otomatik yenilenir."
              checked={cert.autoRenew}
              disabled={autoRenew.isPending}
              onChange={(v) => autoRenew.mutate(v)}
            />
            <ToggleRow
              icon={site.forceHttps ? Lock : LockOpen}
              title="HTTP → HTTPS yönlendirmesi"
              description="Tüm HTTP isteklerini kalıcı olarak (301) HTTPS adresine yönlendirir."
              checked={site.forceHttps}
              disabled={patch.isPending}
              onChange={(v) => patch.mutate({ forceHttps: v })}
            />
            <ToggleRow
              icon={ShieldCheck}
              title="HSTS"
              description="Tarayıcılara bu siteye yalnızca HTTPS ile bağlanmasını söyler. Açtıktan sonra geri dönmek tarayıcı önbelleği nedeniyle zaman alır."
              checked={site.hsts}
              disabled={patch.isPending || !site.forceHttps}
              onChange={(v) => patch.mutate({ hsts: v })}
            />
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="SSL sertifikası silinsin mi?"
        description={
          <>
            <span className="font-mono">{site.displayName}</span> için sertifika silinecek ve site yalnızca HTTP üzerinden yayınlanacak. Bu işlem için parolanız
            istenebilir.
          </>
        }
        confirmLabel="Sertifikayı sil"
        loading={remove.isPending}
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => setConfirmDelete(false) })}
      />
    </Card>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function ToggleRow({
  icon: Icon,
  title,
  description,
  checked,
  disabled,
  onChange,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{title}</div>
        <div className="text-xs text-muted-foreground">{description}</div>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} aria-label={title} />
    </div>
  );
}
