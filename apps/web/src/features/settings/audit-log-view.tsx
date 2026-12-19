'use client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronRight, FileText, Search } from 'lucide-react';
import { Fragment, useDeferredValue, useState } from 'react';
import { PageContainer, PageHeader } from '@/components/page-header';
import { EmptyState, ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Select } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import type { AuditLogItem } from '@/lib/types';
import { cn, formatDateTime } from '@/lib/utils';

const ACTION_LABELS: Record<string, string> = {
  'auth.login': 'Giriş',
  'auth.logout': 'Çıkış',
  'auth.reauth': 'Yeniden doğrulama',
  'auth.password.change': 'Parola değişikliği',
  'auth.password.reset-cli': 'Parola sıfırlama (CLI)',
  'auth.admin.create-cli': 'Yönetici oluşturma (CLI)',
  'auth.session.revoke': 'Oturum sonlandırma',
  'settings.general.update': 'Genel ayarlar',
  'settings.ssl.update': 'SSL ayarları',
  'settings.backup.update': 'Yedekleme ayarları',
  'settings.security.ip-allowlist': 'IP erişim listesi',
  'system.reboot': 'Sunucu yeniden başlatma',
  'service.start': 'Servis başlatma',
  'service.stop': 'Servis durdurma',
  'service.restart': 'Servis yeniden başlatma',
  'service.reload': 'Servis yeniden yükleme',
  'backup.create': 'Yedek alma',
  'backup.restore': 'Yedekten geri yükleme',
  'backup.delete': 'Yedek silme',
  'domain.create': 'Alan adı ekleme',
  'domain.update': 'Alan adı güncelleme',
  'domain.delete': 'Alan adı silme',
  'subdomain.create': 'Alt alan adı ekleme',
  'subdomain.delete': 'Alt alan adı silme',
  'ssl.issue': 'SSL oluşturma',
  'ssl.renew': 'SSL yenileme',
  'ssl.delete': 'SSL silme',
  'website.create': 'Web sitesi oluşturma',
  'website.update': 'Web sitesi güncelleme',
  'website.delete': 'Web sitesi silme',
  'website.deploy': 'Dağıtım',
  'website.env.update': 'Ortam değişkenleri',
  'database.create': 'Veritabanı oluşturma',
  'database.drop': 'Veritabanı silme',
  'database.grant': 'Veritabanı yetkisi',
  'database.revoke': 'Yetki geri alma',
  'database.user.create': 'Veritabanı kullanıcısı oluşturma',
  'database.user.drop': 'Veritabanı kullanıcısı silme',
  'database.user.password': 'Veritabanı parolası',
  'file.write': 'Dosya kaydetme',
  'file.delete': 'Dosya silme',
  'file.upload': 'Dosya yükleme',
};

const CATEGORIES: Array<[string, string]> = [
  ['', 'Tüm işlemler'],
  ['auth', 'Oturum ve hesap'],
  ['domain', 'Alan adları'],
  ['subdomain', 'Alt alan adları'],
  ['ssl', 'SSL'],
  ['website', 'Web siteleri'],
  ['file', 'Dosyalar'],
  ['database', 'Veritabanları'],
  ['service', 'Servisler'],
  ['backup', 'Yedekler'],
  ['settings', 'Ayarlar'],
  ['system', 'Sistem'],
];

function toIso(local: string): string | undefined {
  if (!local) return undefined;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function AuditLogView({ embedded = false }: { embedded?: boolean }) {
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [text, setText] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const q2 = useDeferredValue(text.trim());

  const q = useInfiniteQuery({
    queryKey: ['audit-logs', category, status, q2, since, until],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (pageParam) p.set('cursor', pageParam);
      if (category) p.set('action', category);
      if (status) p.set('status', status);
      if (q2) p.set('q', q2);
      const s = toIso(since);
      const u = toIso(until);
      if (s) p.set('since', s);
      if (u) p.set('until', u);
      return api<{ items: AuditLogItem[]; nextCursor: string | null }>(`/audit-logs?${p.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 30_000,
  });
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = !!(category || status || q2 || since || until);

  const filters = (
    <div className="flex flex-wrap items-center gap-2">
      <Select aria-label="İşlem türü" className="w-44" value={category} onChange={(e) => setCategory(e.target.value)}>
        {CATEGORIES.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
      <Select aria-label="Sonuç" className="w-36" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">Tüm sonuçlar</option>
        <option value="SUCCESS">Başarılı</option>
        <option value="FAILURE">Başarısız</option>
      </Select>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input className="w-56 pl-8" placeholder="Hedef, kullanıcı, IP, mesaj" maxLength={100} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <Input type="datetime-local" aria-label="Başlangıç" className="w-48" value={since} onChange={(e) => setSince(e.target.value)} />
      <Input type="datetime-local" aria-label="Bitiş" className="w-48" value={until} onChange={(e) => setUntil(e.target.value)} />
      {filtered && (
        <Button
          variant="ghost"
          onClick={() => {
            setCategory('');
            setStatus('');
            setText('');
            setSince('');
            setUntil('');
          }}
        >
          Temizle
        </Button>
      )}
    </div>
  );

  const body = q.isError ? (
    <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />
  ) : (
    <Card className="overflow-hidden">
      <Table>
        <THead>
          <tr>
            <TH className="w-6" />
            <TH className="w-44">Zaman</TH>
            <TH>İşlem</TH>
            <TH>Sonuç</TH>
            <TH>Kullanıcı</TH>
            <TH>IP</TH>
            <TH className="hidden lg:table-cell">Hedef / Ayrıntı</TH>
          </tr>
        </THead>
        <TBody>
          {q.isLoading &&
            Array.from({ length: 8 }).map((_, i) => (
              <TR key={i}>
                <TD colSpan={7}>
                  <Skeleton className="h-4 w-full" />
                </TD>
              </TR>
            ))}
          {items.map((l) => {
            const expandable = !!l.metadata || !!l.message;
            const isOpen = open === l.id;
            return (
              <Fragment key={l.id}>
                <TR className={cn(expandable && 'cursor-pointer')} onClick={() => expandable && setOpen(isOpen ? null : l.id)}>
                  <TD className="pr-0">{expandable && <ChevronRight className={cn('size-3.5 text-muted-foreground transition-transform', isOpen && 'rotate-90')} />}</TD>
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
                {isOpen && (
                  <TR className="bg-muted/30 hover:bg-muted/30">
                    <TD />
                    <TD colSpan={6} className="space-y-2 py-3">
                      {l.target && (
                        <div className="text-xs">
                          <span className="text-muted-foreground">Hedef: </span>
                          <span className="font-mono">{l.target}</span>
                        </div>
                      )}
                      {l.message && <div className="whitespace-pre-wrap text-xs text-danger">{l.message}</div>}
                      {!!l.metadata && <pre className="max-h-64 overflow-auto rounded-md border bg-surface p-2 font-mono text-[11px]">{JSON.stringify(l.metadata, null, 2)}</pre>}
                    </TD>
                  </TR>
                )}
              </Fragment>
            );
          })}
        </TBody>
      </Table>
      {!q.isLoading && items.length === 0 && <EmptyState icon={FileText} title="Kayıt bulunamadı" description={filtered ? 'Bu filtrelerle eşleşen işlem yok.' : 'Henüz işlem kaydı yok.'} />}
      {q.hasNextPage && (
        <div className="border-t p-3 text-center">
          <Button variant="secondary" size="sm" onClick={() => void q.fetchNextPage()} loading={q.isFetchingNextPage}>
            Daha fazla yükle
          </Button>
        </div>
      )}
    </Card>
  );

  if (embedded) {
    return (
      <div className="space-y-3">
        {filters}
        {body}
      </div>
    );
  }
  return (
    <PageContainer>
      <PageHeader title="İşlem kayıtları" description="Panelde yapılan tüm işlemlerin kaydı (audit log)." />
      <div className="mb-3">{filters}</div>
      {body}
    </PageContainer>
  );
}
