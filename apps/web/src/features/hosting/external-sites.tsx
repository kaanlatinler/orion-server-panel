'use client';
import { useQuery } from '@tanstack/react-query';
import { ArchiveRestore, ArrowRightLeft, ExternalLink, FileCog, FolderOpen, Lock, MoreHorizontal, Pencil, Power, PowerOff, Server, ShieldCheck, Unlink } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { ErrorState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { FieldHint, Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Checkbox, Select } from '@/components/ui/switch';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage } from '@/lib/api';
import type { CertItem, ConfigChange, ExternalSiteItem, PrecheckResult } from '@/lib/types';
import { NginxEditor } from './nginx-editor';

const KEYS = ['external-sites', 'nginx-files', 'certificates', 'config-snapshots'];
const base = (s: ExternalSiteItem) => `/hosting/external-sites/${encodeURIComponent(s.hostname)}`;
/** Site dosyalarının bulunduğu dizin (uygulamada çalışma dizini, statik sitede web kökü). */
const filesDir = (s: ExternalSiteItem) => (s.kind === 'proxy' ? s.appDir : s.rootExists ? s.root : undefined);

export function useExternalSites() {
  return useQuery({
    queryKey: ['external-sites'],
    queryFn: () => api<{ items: ExternalSiteItem[] }>('/hosting/external-sites').then((r) => r.items),
    refetchInterval: 60_000,
  });
}

function ServiceState({ site }: { site: ExternalSiteItem }) {
  if (!site.service) return <span className="text-[13px] text-muted-foreground">—</span>;
  const tone = site.serviceState === 'active' ? 'success' : site.serviceState === 'failed' ? 'danger' : site.serviceState ? 'warning' : 'neutral';
  const label = site.serviceState === 'active' ? 'Çalışıyor' : site.serviceState === 'failed' ? 'Hata' : site.serviceState === 'inactive' ? 'Durdu' : (site.serviceState ?? 'Bilinmiyor');
  return (
    <div>
      <Badge tone={tone} dot>
        {label}
      </Badge>
      <div className="mt-1 font-mono text-[11px] text-muted-foreground">{site.service}</div>
    </div>
  );
}

export function CertDays({ https, days }: { https: boolean; days: number | null }) {
  if (!https) return <Badge tone="warning">HTTPS yok</Badge>;
  if (days === null) return <Badge>HTTPS</Badge>;
  return (
    <Badge tone={days < 0 ? 'danger' : days < 14 ? 'warning' : 'success'}>
      <Lock className="size-3" />
      {days < 0 ? 'Süresi doldu' : `${days} gün`}
    </Badge>
  );
}

function Target({ site }: { site: ExternalSiteItem }) {
  const Icon = site.kind === 'proxy' ? Server : site.kind === 'redirect' ? ArrowRightLeft : FolderOpen;
  const label = { proxy: 'Uygulama', php: 'PHP', static: 'Statik', redirect: 'Yönlendirme' }[site.kind];
  const path = site.kind === 'proxy' ? (site.appDir ?? site.upstream) : site.root;
  return (
    <div className="text-[13px]">
      <span className="inline-flex items-center gap-1.5">
        <Icon className="size-3.5 text-muted-foreground" />
        {label}
        {site.port ? <span className="font-mono text-xs text-muted-foreground">:{site.port}</span> : null}
      </span>
      {path && (
        <div className="max-w-64 truncate font-mono text-[11px] text-muted-foreground" title={path}>
          {path}
          {site.kind !== 'proxy' && !site.rootExists && <span className="text-danger"> (dizin yok)</span>}
        </div>
      )}
    </div>
  );
}

type Action = { kind: 'edit' | 'ssl' | 'remove' | 'nginx'; site: ExternalSiteItem } | null;

/** Panel kurulmadan önce veya panel dışında yapılandırılmış siteler. Doğrudan Nginx yapılandırmasından okunur. */
export function ExternalSites({ only, title = 'Sunucuda bulunan siteler' }: { only?: 'domains' | 'subdomains'; title?: string }) {
  const list = useExternalSites();
  const [action, setAction] = useState<Action>(null);
  const enable = useAction((v: { path: string; enabled: boolean }) => api('/server-config/nginx/enable', { method: 'POST', body: v }), (_r, v) => (v.enabled ? 'Site yeniden yayında.' : 'Site yayından kaldırıldı; dosyaları ve ayarları duruyor.'), KEYS);
  const remove = useAction((s: ExternalSiteItem) => api<ConfigChange>(base(s), { method: 'DELETE' }), 'Nginx tanımı kaldırıldı. Site dosyalarına dokunulmadı; Nginx > Geçmiş bölümünden geri alabilirsiniz.', KEYS);
  const items = (list.data ?? []).filter((s) => !only || (only === 'subdomains') === s.subdomain);
  const close = () => setAction(null);

  return (
    <Card className="mt-6 overflow-hidden">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          Panel dışında kurulmuş siteler Nginx yapılandırmasından otomatik okunur. Düzenlemeler yalnızca ilgili satırları değiştirir; her değişiklikten önce dosya yedeklenir, Nginx testi başarısız olursa geri alınır.
        </CardDescription>
      </CardHeader>
      {list.isError && <ErrorState className="m-4" message={errorMessage(list.error)} onRetry={() => void list.refetch()} />}
      {list.isPending && <Skeleton className="m-4 h-40" />}
      {list.data && items.length === 0 && <p className="border-t px-4 py-6 text-center text-[13px] text-muted-foreground">Panel dışında kurulmuş {only === 'subdomains' ? 'alt alan adı' : 'site'} bulunamadı.</p>}
      {items.length > 0 && (
        <Table>
          <THead>
            <TR>
              <TH>Adres</TH>
              <TH>Tür ve dizin</TH>
              <TH>Servis</TH>
              <TH>SSL</TH>
              <TH>Nginx dosyası</TH>
              <TH className="w-10" />
            </TR>
          </THead>
          <TBody>
            {items.map((s) => {
              const dir = filesDir(s);
              return (
                <TR key={`${s.hostname}-${s.configFile}`}>
                  <TD>
                    <span className="inline-flex items-center gap-1.5">
                      <a href={`${s.https ? 'https' : 'http'}://${s.hostname}`} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium hover:underline">
                        {s.displayName}
                        <ExternalLink className="size-3 text-muted-foreground" />
                      </a>
                      {!s.enabled && <Badge>Devre dışı</Badge>}
                      {s.panel && <Badge tone="info">Panel adresi</Badge>}
                    </span>
                    {s.aliases.length > 0 && <div className="text-[11px] text-muted-foreground">{s.aliases.join(', ')}</div>}
                    {s.subdomain && !only && <div className="text-[11px] text-muted-foreground">Alt alan adı · {s.domain}</div>}
                  </TD>
                  <TD className="py-2">
                    <Target site={s} />
                  </TD>
                  <TD>
                    <ServiceState site={s} />
                  </TD>
                  <TD>
                    <CertDays https={s.https} days={s.certDaysLeft} />
                  </TD>
                  <TD>
                    <button type="button" className="font-mono text-[11px] text-muted-foreground hover:text-foreground hover:underline" onClick={() => setAction({ kind: 'nginx', site: s })}>
                      {s.configFile}
                    </button>
                  </TD>
                  <TD>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`${s.displayName} işlemleri`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {dir && (
                          <DropdownMenuItem asChild>
                            <Link href={`/files?path=${encodeURIComponent(dir)}`}>
                              <FolderOpen />
                              Dosyaları yönet
                            </Link>
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onSelect={() => setAction({ kind: 'nginx', site: s })}>
                          <FileCog />
                          Nginx yapılandırması
                        </DropdownMenuItem>
                        {!s.panel && (
                          <>
                            <DropdownMenuItem onSelect={() => setAction({ kind: 'edit', site: s })}>
                              <Pencil />
                              Dizin ve ek adresler
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setAction({ kind: 'ssl', site: s })}>
                              <ShieldCheck />
                              SSL sertifikası
                            </DropdownMenuItem>
                            {dir && (
                              <DropdownMenuItem asChild>
                                <Link href={`/backups?new=${encodeURIComponent(`external:${s.hostname}`)}`}>
                                  <ArchiveRestore />
                                  Yedek al
                                </Link>
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => enable.mutate({ path: s.configFile, enabled: !s.enabled })}>
                              {s.enabled ? <PowerOff /> : <Power />}
                              {s.enabled ? 'Yayından kaldır' : 'Yayına al'}
                            </DropdownMenuItem>
                            <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setAction({ kind: 'remove', site: s })}>
                              <Unlink />
                              Nginx tanımını sil
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}
      {action?.kind === 'nginx' && <NginxEditor path={action.site.configFile} onClose={close} />}
      {action?.kind === 'edit' && <EditDialog site={action.site} onClose={close} />}
      {action?.kind === 'ssl' && <SslDialog site={action.site} onClose={close} />}
      <ConfirmDialog
        open={action?.kind === 'remove'}
        onOpenChange={(o) => !o && close()}
        title={`${action?.site.displayName} yayından silinsin mi?`}
        description={
          <>
            Yalnızca bu adresin Nginx tanımı kaldırılır. Site dosyaları, veritabanı, SSL sertifikası ve uygulama servisi <strong>silinmez</strong>. Yapılandırmanın önceki hâli saklanır ve Nginx &gt; Geçmiş bölümünden geri alınabilir.
          </>
        }
        confirmLabel="Tanımı sil"
        confirmText={action?.site.hostname}
        loading={remove.isPending}
        onConfirm={() => action && remove.mutate(action.site, { onSuccess: close })}
      />
    </Card>
  );
}

function EditDialog({ site, onClose }: { site: ExternalSiteItem; onClose: () => void }) {
  const [root, setRoot] = useState(site.root ?? '');
  const [aliases, setAliases] = useState(site.aliases.join('\n'));
  const save = useAction((body: { root?: string; aliases?: string[] }) => api<ConfigChange>(base(site), { method: 'PATCH', body }), 'Nginx yapılandırması güncellendi.', KEYS);
  const list = aliases.split(/[\s,]+/).map((a) => a.trim().toLowerCase()).filter(Boolean);
  const body: { root?: string; aliases?: string[] } = {};
  if (site.root && root.trim() !== site.root) body.root = root.trim();
  if (list.join() !== site.aliases.join()) body.aliases = list;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(body, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>{site.displayName}</DialogTitle>
            <DialogDescription>Yalnızca bu satırlar değiştirilir, yapılandırmanın geri kalanı aynen kalır.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {site.root ? (
              <div className="space-y-1.5">
                <Label htmlFor="ext-root">Web kök dizini</Label>
                <Input id="ext-root" className="font-mono" value={root} onChange={(e) => setRoot(e.target.value)} spellCheck={false} />
                <FieldHint>Dizin sunucuda var olmalı. Dosyalar taşınmaz.</FieldHint>
              </div>
            ) : (
              <p className="text-[13px] text-muted-foreground">Bu site bir web kök dizini kullanmıyor{site.upstream ? ` (${site.upstream} adresine yönlendiriliyor)` : ''}. Diğer ayarlar için Nginx yapılandırmasını düzenleyin.</p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="ext-alias">Ek adresler</Label>
              <textarea id="ext-alias" rows={3} className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-2 font-mono text-[13px]" value={aliases} onChange={(e) => setAliases(e.target.value)} spellCheck={false} placeholder={`www.${site.hostname}`} />
              <FieldHint>Her satıra bir alan adı. Aynı siteye yönlenen adresler.</FieldHint>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" loading={save.isPending} disabled={!Object.keys(body).length}>
              Kaydet
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SslDialog({ site, onClose }: { site: ExternalSiteItem; onClose: () => void }) {
  const [force, setForce] = useState(true);
  const [cert, setCert] = useState('');
  const certs = useQuery({ queryKey: ['certificates'], queryFn: () => api<{ items: CertItem[] }>('/certificates').then((r) => r.items) });
  const check = useAction(() => api<{ results: PrecheckResult[] }>(`${base(site)}/ssl/precheck`, { method: 'POST' }), null, []);
  const issue = useAction(() => api<CertItem>(`${base(site)}/ssl/issue`, { method: 'POST', body: { forceHttps: force } }), 'Sertifika oluşturuldu ve siteye bağlandı.', KEYS);
  const attach = useAction(() => api<ConfigChange>(`${base(site)}/ssl/attach`, { method: 'POST', body: { name: cert, forceHttps: force } }), 'Sertifika siteye bağlandı.', KEYS);
  const names = [site.hostname, ...site.aliases];
  const usable = (certs.data ?? []).filter((c) => !c.error && new Date(c.notAfter).getTime() > Date.now() && c.names.some((n) => n === site.hostname || (n.startsWith('*.') && site.hostname.split('.').slice(1).join('.') === n.slice(2))));
  const busy = issue.isPending || attach.isPending;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{site.displayName}: SSL</DialogTitle>
          <DialogDescription>
            {site.https ? `Şu anda HTTPS açık${site.certDaysLeft !== null ? `, sertifikanın bitmesine ${site.certDaysLeft} gün var` : ''}.` : 'Bu sitede HTTPS yok.'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {site.certPath && <p className="break-all font-mono text-xs text-muted-foreground">{site.certPath}</p>}
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={force} onChange={(e) => setForce(e.target.checked)} />
            HTTP isteklerini HTTPS adresine yönlendir
          </label>
          <div className="space-y-2 rounded-md border p-3">
            <div className="text-[13px] font-medium">Let&apos;s Encrypt sertifikası {site.https ? 'yeniden ' : ''}oluştur</div>
            <p className="text-xs text-muted-foreground">{names.join(', ')} için. Alan adları bu sunucuyu göstermeli ve 80 portu dışarıdan erişilebilir olmalı.</p>
            {check.data && (
              <ul className="space-y-1 text-xs">
                {check.data.results.map((r) => (
                  <li key={r.name} className={r.httpOk ? 'text-success' : 'text-danger'}>
                    {r.name}: {r.httpOk ? 'doğrulama bu sunucuya ulaşıyor' : (r.dnsError ?? r.httpError ?? 'ulaşılamadı')}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" loading={check.isPending} disabled={busy} onClick={() => check.mutate()}>
                DNS kontrolü
              </Button>
              <Button size="sm" loading={issue.isPending} disabled={busy} onClick={() => issue.mutate(undefined, { onSuccess: onClose })}>
                <ShieldCheck />
                Oluştur
              </Button>
            </div>
          </div>
          <div className="space-y-2 rounded-md border p-3">
            <div className="text-[13px] font-medium">Sunucudaki bir sertifikayı kullan</div>
            {usable.length === 0 ? (
              <p className="text-xs text-muted-foreground">{certs.isPending ? 'Sertifikalar okunuyor…' : 'Bu adresi kapsayan geçerli bir sertifika bulunamadı.'}</p>
            ) : (
              <div className="flex gap-2">
                <Select value={cert} onChange={(e) => setCert(e.target.value)} aria-label="Sertifika">
                  <option value="">Seçin</option>
                  {usable.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.issuer})
                    </option>
                  ))}
                </Select>
                <Button variant="secondary" loading={attach.isPending} disabled={!cert || busy} onClick={() => attach.mutate(undefined, { onSuccess: onClose })}>
                  Bağla
                </Button>
              </div>
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
