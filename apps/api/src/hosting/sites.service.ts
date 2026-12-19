import { Injectable } from '@nestjs/common';
import { Application, AuditStatus, Certificate, Prisma, SiteStatus, Website, WebsiteType } from '@prisma/client';
import { AgentClient } from '../agent/agent.client';
import type { PrecheckResult, SiteSpec } from '../agent/agent.types';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { AuthContext } from '../common/types';
import { PrismaService } from '../prisma/prisma.service';
import { relativeDocumentRoot, resolveDocumentRoot } from './hostname';
import { KeyedLock } from './keyed-lock';
import { ServerAddressService } from './server-address.service';

export type SiteKind = 'domain' | 'subdomain';

/** Alan adı ve alt alan adı için ortak site görünümü. */
export interface SiteRecord {
  kind: SiteKind;
  id: string;
  hostname: string;
  /** DNS bölgesi (kayıtlı alan adı). Alt alan adında üst alan adıdır. */
  zone: string;
  serverNames: string[];
  rootPath: string;
  documentRoot: string;
  status: SiteStatus;
  forceHttps: boolean;
  hsts: boolean;
  certificate: Certificate | null;
  website: (Website & { application: Application | null }) | null;
}

export interface SitePatch {
  documentRoot?: string;
  forceHttps?: boolean;
  hsts?: boolean;
  enabled?: boolean;
  ssl?: boolean;
  serverNames?: string[];
}

export interface Actor {
  auth: AuthContext;
  ip: string;
}

export interface DnsRecord {
  type: 'A' | 'AAAA';
  host: string;
  name: string;
  value: string;
}

export function hasIssuedCert(cert: Certificate | null | undefined): boolean {
  return !!cert?.issuedAt;
}

/** Web sitesi türüne göre Nginx site türü. Web sitesi yoksa static. */
export function siteKindSpec(w: SiteRecord['website']): Pick<SiteSpec, 'kind' | 'spa' | 'proxyPort' | 'maxBodyMb'> {
  if (!w) return { kind: 'static' };
  switch (w.type) {
    case WebsiteType.PHP: {
      const settings = (w.phpSettings ?? {}) as { uploadMaxMb?: number };
      return { kind: 'php', maxBodyMb: settings.uploadMaxMb ?? 64 };
    }
    case WebsiteType.NODE:
    case WebsiteType.PYTHON:
      if (!w.application) return { kind: 'static' };
      return { kind: 'proxy', proxyPort: w.application.port, maxBodyMb: 100 };
    default:
      return { kind: 'static', spa: w.spa };
  }
}

@Injectable()
export class SitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
    private readonly lock: KeyedLock,
    private readonly addresses: ServerAddressService,
  ) {}

  async load(kind: SiteKind, id: string): Promise<SiteRecord> {
    if (kind === 'domain') {
      const d = await this.prisma.domain.findUnique({ where: { id }, include: { certificate: true, website: { include: { application: true } } } });
      if (!d) throw new AppError('NOT_FOUND', 'Alan adı bulunamadı.');
      return {
        kind,
        id: d.id,
        hostname: d.name,
        zone: d.name,
        serverNames: d.withWww ? [d.name, `www.${d.name}`] : [d.name],
        rootPath: d.rootPath,
        documentRoot: d.documentRoot,
        status: d.status,
        forceHttps: d.forceHttps,
        hsts: d.hsts,
        certificate: d.certificate,
        website: d.website,
      };
    }
    const s = await this.prisma.subdomain.findUnique({ where: { id }, include: { certificate: true, website: { include: { application: true } }, domain: { select: { name: true } } } });
    if (!s) throw new AppError('NOT_FOUND', 'Alt alan adı bulunamadı.');
    return {
      kind,
      id: s.id,
      hostname: s.fqdn,
      zone: s.domain.name,
      serverNames: [s.fqdn],
      rootPath: s.rootPath,
      documentRoot: s.documentRoot,
      status: s.status,
      forceHttps: s.forceHttps,
      hsts: s.hsts,
      certificate: s.certificate,
      website: s.website,
    };
  }

  toSpec(site: SiteRecord, patch: SitePatch = {}): SiteSpec {
    const ssl = patch.ssl ?? hasIssuedCert(site.certificate);
    return {
      name: site.hostname,
      serverNames: patch.serverNames ?? site.serverNames,
      rootPath: site.rootPath,
      documentRoot: patch.documentRoot ?? site.documentRoot,
      enabled: patch.enabled ?? site.status !== SiteStatus.DISABLED,
      ssl,
      forceHttps: ssl && (patch.forceHttps ?? site.forceHttps),
      hsts: ssl && (patch.hsts ?? site.hsts),
      ...siteKindSpec(site.website),
    };
  }

  /** Sitenin uygulama servisini ve PHP havuzunu kaldırır (dosyalara dokunmaz). */
  async teardownWebsite(site: SiteRecord): Promise<void> {
    if (!site.website) return;
    if (site.website.application) await this.agent.call('app.remove', { name: site.hostname });
    if (site.website.type === WebsiteType.PHP) await this.agent.call('php.pool.remove', { name: site.hostname });
  }

  /** Belirtilen site için yalnızca DB alanlarını günceller. */
  async save(kind: SiteKind, id: string, data: Prisma.DomainUpdateInput & Prisma.SubdomainUpdateInput): Promise<void> {
    if (kind === 'domain') await this.prisma.domain.update({ where: { id }, data });
    else await this.prisma.subdomain.update({ where: { id }, data });
  }

  /**
   * Yapılandırmayı agent'a uygular. Başarılıysa DB'yi günceller.
   * Başarısızsa agent önceki Nginx yapılandırmasını geri yükler; daha önce hiç yayınlanmamış site ERROR olarak işaretlenir,
   * yayında olan sitenin DB kaydı değişmez (sistem tutarlı kalır).
   */
  async apply(site: SiteRecord, patch: SitePatch, dbPatch: Prisma.DomainUpdateInput & Prisma.SubdomainUpdateInput = {}): Promise<void> {
    const spec = this.toSpec(site, patch);
    try {
      await this.agent.call('site.apply', spec);
    } catch (err) {
      if (site.status === SiteStatus.PROVISIONING || site.status === SiteStatus.ERROR) {
        await this.save(site.kind, site.id, { status: SiteStatus.ERROR, lastError: (err as Error).message });
      }
      throw err;
    }
    await this.save(site.kind, site.id, {
      ...dbPatch,
      status: spec.enabled ? SiteStatus.ACTIVE : SiteStatus.DISABLED,
      lastError: null,
    });
  }

  async update(kind: SiteKind, id: string, input: { documentRoot?: string; forceHttps?: boolean; hsts?: boolean }, actor: Actor) {
    const site = await this.load(kind, id);
    const patch: SitePatch = {};
    const db: Prisma.DomainUpdateInput = {};
    if (input.documentRoot !== undefined) {
      patch.documentRoot = resolveDocumentRoot(site.rootPath, input.documentRoot);
      db.documentRoot = patch.documentRoot;
    }
    if (input.forceHttps !== undefined) {
      patch.forceHttps = input.forceHttps;
      db.forceHttps = input.forceHttps;
    }
    if (input.hsts !== undefined) {
      if (input.hsts && !hasIssuedCert(site.certificate)) throw new AppError('VALIDATION_ERROR', 'HSTS için önce SSL sertifikası oluşturun.');
      patch.hsts = input.hsts;
      db.hsts = input.hsts;
    }
    await this.run(site, `${kind}.update`, actor, () => this.apply(site, patch, db), { changes: input });
  }

  async setEnabled(kind: SiteKind, id: string, enabled: boolean, actor: Actor) {
    const site = await this.load(kind, id);
    await this.run(site, `${kind}.${enabled ? 'enable' : 'disable'}`, actor, () => this.apply(site, { enabled }));
  }

  async reapply(kind: SiteKind, id: string, actor: Actor) {
    const site = await this.load(kind, id);
    const enabled = site.status !== SiteStatus.DISABLED;
    await this.run(site, `${kind}.reapply`, actor, () => this.apply(site, { enabled }));
  }

  /** Site kilidi + audit kaydı ile işlemi yürütür. */
  async run<T>(site: SiteRecord, action: string, actor: Actor, fn: () => Promise<T>, metadata?: Prisma.InputJsonValue): Promise<T> {
    return this.lock.run(site.hostname, async () => {
      try {
        const r = await fn();
        await this.audit.record({ action, status: AuditStatus.SUCCESS, userId: actor.auth.userId, username: actor.auth.username, ip: actor.ip, target: site.hostname, metadata });
        return r;
      } catch (err) {
        await this.audit.record({
          action,
          status: AuditStatus.FAILURE,
          userId: actor.auth.userId,
          username: actor.auth.username,
          ip: actor.ip,
          target: site.hostname,
          message: (err as Error).message,
          metadata,
        });
        throw err;
      }
    });
  }

  async dnsRecords(site: SiteRecord) {
    const addr = await this.addresses.get();
    const records: DnsRecord[] = [];
    for (const name of site.serverNames) {
      const label = name === site.zone ? '@' : name.slice(0, -(site.zone.length + 1));
      if (addr.ipv4) records.push({ type: 'A', host: name, name: label, value: addr.ipv4 });
      if (addr.ipv6) records.push({ type: 'AAAA', host: name, name: label, value: addr.ipv6 });
    }
    return { addresses: addr, records };
  }

  async checkDns(site: SiteRecord): Promise<PrecheckResult[]> {
    const expected = await this.addresses.expectedIps();
    if (expected.length === 0) throw new AppError('VALIDATION_ERROR', 'Sunucunun IP adresi belirlenemedi. Ayarlar > Genel bölümünden genel IP girin.');
    return this.agent.call('ssl.precheck', { names: site.serverNames, expectedIps: expected }, { timeoutMs: 60_000 });
  }

  present(site: SiteRecord) {
    return {
      relativeDocumentRoot: relativeDocumentRoot(site.rootPath, site.documentRoot),
      serverNames: site.serverNames,
    };
  }
}
