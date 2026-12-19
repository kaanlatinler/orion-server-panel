'use client';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AddSubdomainDialog } from './add-site-dialogs';
import { useDomain } from './queries';
import { SiteDetail } from './site-detail';
import { SubdomainTable } from './subdomain-table';

export function DomainDetailView({ id }: { id: string }) {
  const q = useDomain(id);
  const [adding, setAdding] = useState(false);
  const d = q.data;
  const extra = d && (
    <Card className="overflow-hidden">
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1">
          <CardTitle>Alt alan adları</CardTitle>
          <CardDescription>{d.displayName} altında oluşturulan siteler.</CardDescription>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
          <Plus />
          Alt alan adı ekle
        </Button>
      </CardHeader>
      {d.subdomains.length === 0 ? (
        <p className="border-t px-4 py-6 text-center text-[13px] text-muted-foreground">Bu alan adına bağlı alt alan adı yok.</p>
      ) : (
        <div className="border-t">
          <SubdomainTable items={d.subdomains} />
        </div>
      )}
      <AddSubdomainDialog open={adding} onOpenChange={setAdding} fixedDomain={{ id: d.id, hostname: d.hostname }} />
    </Card>
  );
  return (
    <SiteDetail
      kind="domain"
      query={q}
      back={{ href: '/domains', label: 'Alan adları' }}
      extra={extra}
      deleteBlockedReason={
        d && d.subdomains.length > 0 ? `Bu alan adına bağlı ${d.subdomains.length} alt alan adı var. Önce alt alan adlarını silin.` : undefined
      }
    />
  );
}
