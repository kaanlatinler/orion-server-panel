'use client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { FileText, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import type { AuditLogItem } from '@/lib/types';
import { formatDateTime } from '@/lib/utils';

const ACTION_LABELS: Record<string, string> = {
  'auth.login': 'Giriş',
  'auth.logout': 'Çıkış',
  'auth.reauth': 'Yeniden doğrulama',
  'auth.password.change': 'Parola değişikliği',
  'auth.password.reset-cli': 'Parola sıfırlama (CLI)',
  'auth.admin.create-cli': 'Yönetici oluşturma (CLI)',
  'auth.session.revoke': 'Oturum sonlandırma',
  'settings.general.update': 'Genel ayarlar',
  'settings.security.ip-allowlist': 'IP erişim listesi',
  'system.reboot': 'Sunucu yeniden başlatma',
};

export function AuditLogView({ embedded = false }: { embedded?: boolean }) {
  const [filter, setFilter] = useState('');
  const action = useDeferredValue(filter.trim().toLowerCase());
  const valid = /^[a-z0-9._-]*$/.test(action);

  const q = useInfiniteQuery({
    queryKey: ['audit-logs', action],
    enabled: valid,
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (pageParam) p.set('cursor', pageParam);
      if (action) p.set('action', action);
      return api<{ items: AuditLogItem[]; nextCursor: string | null }>(`/audit-logs?${p.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 30_000,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  const search = (
    <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="w-64 pl-8" placeholder="İşleme göre filtrele (ör. auth)" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
  );
  const body = (
    <>
      {q.isError ? (
        <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <THead>
              <tr>
                <TH className="w-44">Zaman</TH>
                <TH>İşlem</TH>
                <TH>Sonuç</TH>
                <TH>Kullanıcı</TH>
                <TH>IP</TH>
                <TH className="hidden lg:table-cell">Ayrıntı</TH>
              </tr>
            </THead>
            <TBody>
              {q.isLoading &&
                Array.from({ length: 8 }).map((_, i) => (
                  <TR key={i}>
                    <TD colSpan={6}>
                      <Skeleton className="h-4 w-full" />
                    </TD>
                  </TR>
                ))}
              {items.map((l) => (
                <TR key={l.id}>
                  <TD className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular">{formatDateTime(l.createdAt)}</TD>
                  <TD>
                    <div>{ACTION_LABELS[l.action] ?? l.action}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">{l.action}</div>
                  </TD>
                  <TD>{l.status === 'SUCCESS' ? <Badge tone="success">Başarılı</Badge> : <Badge tone="danger">Başarısız</Badge>}</TD>
                  <TD>{l.username ?? '—'}</TD>
                  <TD className="font-mono text-xs">{l.ip ?? '—'}</TD>
                  <TD className="hidden max-w-xs truncate text-xs text-muted-foreground lg:table-cell">{[l.target, l.message].filter(Boolean).join(' · ') || '—'}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
          {!q.isLoading && items.length === 0 && <EmptyState icon={FileText} title="Kayıt bulunamadı" description={action ? 'Bu filtreyle eşleşen işlem yok.' : 'Henüz işlem kaydı yok.'} />}
          {q.hasNextPage && (
            <div className="border-t p-3 text-center">
              <Button variant="secondary" size="sm" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>
                Daha fazla yükle
              </Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
  if (embedded) {
    return (
      <div className="space-y-3">
        <div className="flex justify-end">{search}</div>
        {body}
      </div>
    );
  }
  return (
    <PageContainer>
      <PageHeader title="İşlem kayıtları" description="Panelde yapılan tüm işlemlerin kaydı (audit log)." actions={search} />
      {body}
    </PageContainer>
  );
}