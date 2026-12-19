'use client';
import { Activity, AppWindow, ChevronRight, Database, Globe, Power } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { RebootDialog } from '../server/reboot-dialog';

const linkCls = 'flex w-full items-center gap-3 px-4 py-2.5 text-left text-[13px] transition-colors hover:bg-surface-2';

export function QuickActions({ hostname }: { hostname?: string }) {
  const [rebootOpen, setRebootOpen] = useState(false);
  const links = [
    { href: '/domains?add=1', icon: Globe, label: 'Yeni alan adı ekle' },
    { href: '/websites', icon: AppWindow, label: 'Yeni web sitesi yayınla' },
    { href: '/databases', icon: Database, label: 'Yeni veritabanı oluştur' },
    { href: '/services', icon: Activity, label: 'Servisleri görüntüle' },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Hızlı işlemler</CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y">
          {links.map((l) => (
            <li key={l.href}>
              <Link href={l.href} className={linkCls}>
                <l.icon className="size-4 text-muted-foreground" />
                <span className="flex-1">{l.label}</span>
                <ChevronRight className="size-4 text-muted-foreground/60" />
              </Link>
            </li>
          ))}
          <li>
            <button type="button" className={`${linkCls} text-danger disabled:opacity-50`} disabled={!hostname} onClick={() => setRebootOpen(true)}>
              <Power className="size-4" />
              <span className="flex-1">Sunucuyu yeniden başlat</span>
            </button>
          </li>
        </ul>
      </CardContent>
      {hostname && <RebootDialog hostname={hostname} open={rebootOpen} onOpenChange={setRebootOpen} />}
    </Card>
  );
}
