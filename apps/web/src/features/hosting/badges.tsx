import { Badge } from '@/components/ui/badge';
import type { SiteStatus, SslStatus } from '@/lib/types';

export function SiteStatusBadge({ status }: { status: SiteStatus }) {
  switch (status) {
    case 'ACTIVE':
      return <Badge tone="success" dot>Yayında</Badge>;
    case 'DISABLED':
      return <Badge dot>Devre dışı</Badge>;
    case 'PROVISIONING':
      return <Badge tone="info" dot>Hazırlanıyor</Badge>;
    case 'ERROR':
      return <Badge tone="danger" dot>Hata</Badge>;
  }
}

export function SslBadge({ status, staging }: { status: SslStatus; staging?: boolean }) {
  const test = staging ? ' (test)' : '';
  switch (status) {
    case 'ACTIVE':
      return <Badge tone={staging ? 'warning' : 'success'}>Geçerli{test}</Badge>;
    case 'EXPIRING':
      return <Badge tone="warning">Süresi doluyor{test}</Badge>;
    case 'EXPIRED':
      return <Badge tone="danger">Süresi doldu</Badge>;
    case 'FAILED':
      return <Badge tone="danger">Başarısız</Badge>;
    case 'PENDING':
      return <Badge tone="info">Oluşturuluyor</Badge>;
    default:
      return <Badge>Yok</Badge>;
  }
}

export function daysLeft(expiresAt: string | null): number | null {
  if (!expiresAt) return null;
  return Math.floor((new Date(expiresAt).getTime() - Date.now()) / 86_400_000);
}
