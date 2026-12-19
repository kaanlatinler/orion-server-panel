'use client';
import { AlertTriangle, CheckCircle2, Info, RefreshCw, XCircle } from 'lucide-react';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { errorMessage } from '@/lib/api';
import type { SiteKind } from '@/lib/types';
import { CopyButton } from './copy-button';
import { useDnsCheck, useDnsRecords } from './queries';

export function DnsCard({ kind, id }: { kind: SiteKind; id: string }) {
  const dns = useDnsRecords(kind, id);
  const check = useDnsCheck(kind, id);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div className="space-y-1">
          <CardTitle>DNS kayıtları</CardTitle>
          <CardDescription>
            Bu kayıtları alan adınızı yönettiğiniz DNS sağlayıcısında (ör. Cloudflare, kayıt firması) oluşturun. Panel DNS kayıtlarını değiştirmez.
          </CardDescription>
        </div>
        <Button variant="secondary" size="sm" onClick={() => check.mutate()} loading={check.isPending}>
          <RefreshCw />
          Kontrol et
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {dns.isError && <ErrorState message={errorMessage(dns.error)} onRetry={() => void dns.refetch()} />}
        {dns.isPending && <Skeleton className="h-24 w-full" />}
        {dns.data && (
          <>
            {dns.data.addresses.privateIpv4 && (
              <Notice>
                Algılanan IPv4 adresi ({dns.data.addresses.ipv4}) özel ağ adresi. Sunucu NAT arkasındaysa Ayarlar &gt; Genel bölümüne genel IP adresini girin.
              </Notice>
            )}
            {dns.data.records.length === 0 ? (
              <Notice>Sunucunun IP adresi belirlenemedi. Ayarlar &gt; Genel bölümünden genel IP adresini girin.</Notice>
            ) : (
              <div className="overflow-hidden rounded-md border">
                <Table>
                  <THead>
                    <TR>
                      <TH className="w-20">Tür</TH>
                      <TH>Ad (host)</TH>
                      <TH>Değer</TH>
                      <TH className="w-24">TTL</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {dns.data.records.map((r) => (
                      <TR key={`${r.type}-${r.host}`}>
                        <TD className="font-mono text-xs">{r.type}</TD>
                        <TD>
                          <span className="font-mono text-xs">{r.name}</span>
                          <span className="ml-2 text-xs text-muted-foreground">{r.host}</span>
                        </TD>
                        <TD>
                          <div className="flex items-center gap-1">
                            <span className="font-mono text-xs">{r.value}</span>
                            <CopyButton value={r.value} label="IP adresini kopyala" />
                          </div>
                        </TD>
                        <TD className="whitespace-nowrap text-xs text-muted-foreground">Otomatik</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            )}
          </>
        )}
        {check.isError && <ErrorState message={errorMessage(check.error)} />}
        {check.data && (
          <ul className="space-y-1.5 rounded-md border bg-surface-2 p-3 text-[13px]">
            {check.data.map((r) => (
              <li key={r.name} className="flex items-start gap-2">
                {r.dnsOk && r.httpOk ? (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
                ) : r.httpOk ? (
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
                ) : (
                  <XCircle className="mt-0.5 size-4 shrink-0 text-danger" />
                )}
                <div>
                  <span className="font-mono text-xs">{r.name}</span>
                  <span className="ml-2 text-muted-foreground">{r.dnsIps.length ? r.dnsIps.join(', ') : 'kayıt yok'}</span>
                  {r.dnsOk && r.httpOk && <div className="text-muted-foreground">DNS ve HTTP doğrulaması başarılı. SSL oluşturulabilir.</div>}
                  {!r.dnsOk && r.httpOk && (
                    <div className="text-warning">
                      {r.dnsError} Yine de HTTP doğrulaması bu sunucuya ulaştı (CDN veya proxy kullanıyor olabilirsiniz); SSL oluşturulabilir.
                    </div>
                  )}
                  {!r.httpOk && <div className="text-danger">{r.dnsOk ? r.httpError : (r.dnsError ?? r.httpError)}</div>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function Notice({ children, tone = 'info' }: { children: React.ReactNode; tone?: 'info' | 'danger' }) {
  return (
    <div className={tone === 'danger' ? 'flex gap-2 rounded-md border border-danger/30 bg-danger/5 p-3 text-[13px]' : 'flex gap-2 rounded-md border bg-surface-2 p-3 text-[13px]'}>
      <Info className={tone === 'danger' ? 'mt-0.5 size-4 shrink-0 text-danger' : 'mt-0.5 size-4 shrink-0 text-muted-foreground'} />
      <div className="text-muted-foreground">{children}</div>
    </div>
  );
}
