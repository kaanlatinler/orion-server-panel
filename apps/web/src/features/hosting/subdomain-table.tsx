'use client';
import Link from 'next/link';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import type { SubdomainItem } from '@/lib/types';
import { SiteStatusBadge, SslBadge } from './badges';
import { formatDate } from './format';
import { SiteRowMenu } from './site-row-menu';

export function SubdomainTable({ items, showDomain }: { items: SubdomainItem[]; showDomain?: boolean }) {
  return (
    <Table>
      <THead>
        <TR>
          <TH>Alt alan adı</TH>
          {showDomain && <TH>Ana alan adı</TH>}
          <TH>Site dizini</TH>
          <TH>Bağlı uygulama</TH>
          <TH>SSL</TH>
          <TH>Durum</TH>
          <TH>Eklenme</TH>
          <TH className="w-10" />
        </TR>
      </THead>
      <TBody>
        {items.map((s) => (
          <TR key={s.id}>
            <TD>
              <Link href={`/subdomains/${s.id}`} className="font-medium hover:underline">
                {s.displayName}
              </Link>
            </TD>
            {showDomain && (
              <TD>
                <Link href={`/domains/${s.domainId}`} className="text-[13px] text-muted-foreground hover:text-foreground hover:underline">
                  {s.domainName}
                </Link>
              </TD>
            )}
            <TD className="max-w-64 truncate font-mono text-xs text-muted-foreground" title={s.documentRoot}>
              {s.documentRoot}
            </TD>
            <TD className="text-[13px] text-muted-foreground">{s.technology}</TD>
            <TD>
              <SslBadge status={s.sslStatus} staging={s.certificate?.staging} />
            </TD>
            <TD>
              <SiteStatusBadge status={s.status} />
            </TD>
            <TD className="whitespace-nowrap text-[13px] text-muted-foreground">{formatDate(s.createdAt)}</TD>
            <TD>
              <SiteRowMenu kind="subdomain" site={s} />
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
