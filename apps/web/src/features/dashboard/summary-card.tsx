import { AppWindow, Database, Globe, Network, ShieldCheck, SquareStack } from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import type { DashboardSummary } from '@/lib/types';

export function SummaryCard({ data }: { data?: DashboardSummary }) {
  const rows = data
    ? [
        { href: '/domains', icon: Globe, label: 'Alan adları', value: data.domains },
        { href: '/subdomains', icon: Network, label: 'Alt alan adları', value: data.subdomains },
        { href: '/websites', icon: AppWindow, label: 'Yayındaki siteler', value: data.activeWebsites },
        { href: '/applications', icon: SquareStack, label: 'Çalışan Node.js uygulamaları', value: data.runningNodeApps },
        { href: '/databases', icon: Database, label: 'Veritabanları', value: data.databases },
      ]
    : [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Barındırma özeti</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        {!data ? (
          <div className="space-y-3 p-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-5 w-full" />
            ))}
          </div>
        ) : (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.href}>
                <Link href={r.href} className="flex items-center gap-3 px-4 py-2.5 text-[13px] transition-colors hover:bg-surface-2">
                  <r.icon className="size-4 text-muted-foreground" />
                  <span className="flex-1">{r.label}</span>
                  <span className="font-mono tabular">{r.value}</span>
                </Link>
              </li>
            ))}
            <li>
              <Link href="/ssl" className="flex items-center gap-3 px-4 py-2.5 text-[13px] transition-colors hover:bg-surface-2">
                <ShieldCheck className="size-4 text-muted-foreground" />
                <span className="flex-1">SSL sertifikaları</span>
                {data.ssl.total === 0 ? (
                  <span className="text-xs text-muted-foreground">Sertifika yok</span>
                ) : (
                  <span className="flex items-center gap-1.5">
                    <Badge tone="success">{data.ssl.active} geçerli</Badge>
                    {data.ssl.expiringSoon > 0 && <Badge tone="warning">{data.ssl.expiringSoon} yakında</Badge>}
                    {data.ssl.failed > 0 && <Badge tone="danger">{data.ssl.failed} sorunlu</Badge>}
                  </span>
                )}
              </Link>
            </li>
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
