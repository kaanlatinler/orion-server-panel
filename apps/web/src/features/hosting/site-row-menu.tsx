'use client';
import { ExternalLink, MoreHorizontal, Power, PowerOff, Settings2, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { api } from '@/lib/api';
import type { SiteBase, SiteKind } from '@/lib/types';
import { sitePath, useSiteAction } from './queries';

/** Listelerdeki satır işlem menüsü. Silme gibi geri alınamaz işlemler detay sayfasında onayla yapılır. */
export function SiteRowMenu({ kind, site }: { kind: SiteKind; site: SiteBase }) {
  const path = sitePath(kind, site.id);
  const enable = useSiteAction(() => api(`${path}/enable`, { method: 'POST' }), `${site.displayName} yeniden yayında.`);
  const disable = useSiteAction(() => api(`${path}/disable`, { method: 'POST' }), `${site.displayName} devre dışı bırakıldı.`);
  const hasSsl = site.sslStatus !== 'NONE' && site.sslStatus !== 'FAILED';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`${site.displayName} işlemleri`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem asChild>
          <Link href={path}>
            <Settings2 />
            Yönet
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={`${hasSsl ? 'https' : 'http'}://${site.hostname}`} target="_blank" rel="noopener noreferrer">
            <ExternalLink />
            Siteyi aç
          </a>
        </DropdownMenuItem>
        {!hasSsl && (
          <DropdownMenuItem asChild>
            <Link href={`${path}#ssl`}>
              <ShieldCheck />
              SSL oluştur
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {site.status === 'DISABLED' ? (
          <DropdownMenuItem onSelect={() => enable.mutate()}>
            <Power />
            Aktif et
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => disable.mutate()}>
            <PowerOff />
            Devre dışı bırak
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
