'use client';
import { Network, Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { AddSubdomainDialog } from './add-site-dialogs';
import { ExternalSites, useExternalSites } from './external-sites';
import { useDomains, useSubdomains } from './queries';
import { SubdomainTable } from './subdomain-table';

export function SubdomainsView() {
  const subs = useSubdomains();
  const domains = useDomains();
  const [adding, setAdding] = useState(false);
  const external = useExternalSites();
  const noDomains = domains.data?.length === 0 && !external.data?.length;

  return (
    <PageContainer>
      <PageHeader
        title="Alt Alan Adları"
        description="Her alt alan adının ayrı site dizini, Nginx yapılandırması ve SSL sertifikası olur."
        actions={
          <Button onClick={() => setAdding(true)} disabled={noDomains}>
            <Plus />
            Alt alan adı ekle
          </Button>
        }
      />
      {subs.isError && <ErrorState message={errorMessage(subs.error)} onRetry={() => void subs.refetch()} />}
      {subs.isPending && <Skeleton className="h-64 w-full" />}
      {/* Panelde kayıt yokken önce sunucuda bulunanlar gösterilir. */}
      {subs.data?.length === 0 && <ExternalSites only="subdomains" title="Sunucuda bulunan alt alan adları" />}
      {subs.data && subs.data.length === 0 && (
        <Card>
          <EmptyState
            icon={Network}
            title="Panelden eklenen alt alan adı yok"
            description={noDomains ? 'Alt alan adı oluşturmak için önce bir alan adı ekleyin.' : 'api, admin veya test gibi alt alan adları oluşturun.'}
            action={
              noDomains ? (
                <Button asChild>
                  <Link href="/domains?add=1">
                    <Plus />
                    Alan adı ekle
                  </Link>
                </Button>
              ) : (
                <Button onClick={() => setAdding(true)}>
                  <Plus />
                  Alt alan adı ekle
                </Button>
              )
            }
          />
        </Card>
      )}
      {subs.data && subs.data.length > 0 && (
        <Card className="overflow-hidden">
          <SubdomainTable items={subs.data} showDomain />
        </Card>
      )}
      {subs.data?.length !== 0 && <ExternalSites only="subdomains" title="Sunucuda bulunan alt alan adları" />}
      <AddSubdomainDialog open={adding} onOpenChange={setAdding} />
    </PageContainer>
  );
}
