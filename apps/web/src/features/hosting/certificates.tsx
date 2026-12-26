'use client';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage } from '@/lib/api';
import type { CertItem } from '@/lib/types';
import { daysLeft } from './badges';
import { CertDays } from './external-sites';
import { formatDate } from './format';

const KEYS = ['certificates', 'external-sites', 'ssl'];

/** Sunucudaki tüm sertifikalar: Certbot'un yönettikleri ve Nginx'in kullandığı diğer dosyalar. */
export function Certificates() {
  const q = useQuery({ queryKey: ['certificates'], queryFn: () => api<{ items: CertItem[] }>('/certificates').then((r) => r.items) });
  const [remove, setRemove] = useState<CertItem | null>(null);
  const renew = useAction((name: string) => api('/certificates/renew', { method: 'POST', body: { name, force: true } }), (_r, n) => `${n} yenilendi.`, KEYS);
  const del = useAction((name: string) => api('/certificates/delete', { method: 'POST', body: { name } }), (_r, n) => `${n} silindi.`, KEYS);
  return (
    <Card className="mt-6 overflow-hidden">
      <CardHeader>
        <CardTitle>Sunucudaki tüm sertifikalar</CardTitle>
        <CardDescription>Panelden önce oluşturulanlar dahil. Bir site tarafından kullanılan sertifika silinemez.</CardDescription>
      </CardHeader>
      {q.isError && <ErrorState className="m-4" message={errorMessage(q.error)} onRetry={() => void q.refetch()} />}
      {q.isPending && <Skeleton className="m-4 h-32" />}
      {q.data?.length === 0 && <p className="border-t px-4 py-6 text-center text-[13px] text-muted-foreground">Sunucuda sertifika bulunamadı.</p>}
      {!!q.data?.length && (
        <Table>
          <THead>
            <TR>
              <TH>Sertifika</TH>
              <TH>Sağlayıcı</TH>
              <TH>Bitiş</TH>
              <TH>Kullanan siteler</TH>
              <TH className="w-44" />
            </TR>
          </THead>
          <TBody>
            {q.data.map((c) => (
              <TR key={c.path}>
                <TD className="py-2">
                  <div className="font-medium">
                    {c.name}
                    {c.staging && <Badge tone="warning" className="ml-2">Test</Badge>}
                  </div>
                  <div className="max-w-md truncate text-xs text-muted-foreground" title={c.names.join(', ')}>{c.names.join(', ')}</div>
                  <div className="font-mono text-[11px] text-muted-foreground">{c.path}</div>
                  {c.error && <div className="text-xs text-danger">{c.error}</div>}
                </TD>
                <TD className="text-[13px] text-muted-foreground">{c.issuer || '—'}</TD>
                <TD className="whitespace-nowrap text-[13px]">
                  {!c.error && (
                    <>
                      <CertDays https days={daysLeft(c.notAfter)} />
                      <div className="mt-1 text-xs text-muted-foreground">{formatDate(c.notAfter)}</div>
                    </>
                  )}
                </TD>
                <TD className="text-xs text-muted-foreground">{c.usedBy.join(', ') || 'Kullanılmıyor'}</TD>
                <TD className="whitespace-nowrap text-right">
                  {c.renewable && (
                    <>
                      <Button variant="secondary" size="sm" loading={renew.isPending && renew.variables === c.name} onClick={() => renew.mutate(c.name)}>
                        <RefreshCw />
                        Yenile
                      </Button>
                      <Button variant="ghost" size="icon-sm" aria-label={`${c.name} sil`} disabled={c.usedBy.length > 0} title={c.usedBy.length ? 'Bir site tarafından kullanılıyor' : undefined} onClick={() => setRemove(c)}>
                        <Trash2 />
                      </Button>
                    </>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      <ConfirmDialog
        open={!!remove}
        onOpenChange={(o) => !o && setRemove(null)}
        title={`${remove?.name} sertifikası silinsin mi?`}
        description="Sertifika Certbot'tan kaldırılır ve artık yenilenmez."
        confirmLabel="Sertifikayı sil"
        confirmText={remove?.name}
        loading={del.isPending}
        onConfirm={() => remove && del.mutate(remove.name, { onSuccess: () => setRemove(null) })}
      />
    </Card>
  );
}
