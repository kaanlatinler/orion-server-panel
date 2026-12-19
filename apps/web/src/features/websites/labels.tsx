import { Code2, FileCode2, Globe, type LucideIcon, Server } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { AppStatus, DeployStatus, WebsiteType } from '@/lib/types';

export const TYPE_INFO: Record<WebsiteType, { label: string; short: string; icon: LucideIcon; description: string }> = {
  STATIC: { label: 'Static site', short: 'Static', icon: Globe, description: 'HTML, CSS ve JavaScript. İsteğe bağlı derleme adımı (ör. Vite, Astro).' },
  PHP: { label: 'PHP sitesi', short: 'PHP', icon: FileCode2, description: 'PHP-FPM ile çalışır. Laravel ve Composer desteği.' },
  NODE: { label: 'Node.js uygulaması', short: 'Node.js', icon: Server, description: 'Sürekli çalışan süreç. Systemd ile yönetilir, Nginx reverse proxy ile yayınlanır.' },
  PYTHON: { label: 'Python uygulaması', short: 'Python', icon: Code2, description: 'Virtualenv, requirements.txt ve systemd servisi. Nginx reverse proxy.' },
};

export function AppStatusBadge({ status }: { status: AppStatus }) {
  switch (status) {
    case 'RUNNING':
      return <Badge tone="success" dot>Çalışıyor</Badge>;
    case 'STOPPED':
      return <Badge dot>Durdu</Badge>;
    case 'CRASHED':
      return <Badge tone="danger" dot>Çöktü</Badge>;
    default:
      return <Badge tone="warning" dot>Bilinmiyor</Badge>;
  }
}

export function DeployStatusBadge({ status }: { status: DeployStatus }) {
  switch (status) {
    case 'SUCCEEDED':
      return <Badge tone="success">Başarılı</Badge>;
    case 'FAILED':
      return <Badge tone="danger">Başarısız</Badge>;
    case 'RUNNING':
      return <Badge tone="info" dot>Çalışıyor</Badge>;
    default:
      return <Badge tone="info">Sırada</Badge>;
  }
}

export const TRIGGER_LABEL: Record<string, string> = { manual: 'Elle', initial: 'İlk kurulum', webhook: 'Webhook' };

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${u[i]}`;
}

export function duration(start: string | null, end: string | null): string {
  if (!start) return '—';
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} sn` : `${Math.floor(s / 60)} dk ${s % 60} sn`;
}
