import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { AuditStatus, Certificate, SslStatus } from '@prisma/client';
import { AgentClient } from '../agent/agent.client';
import type { CertInfo } from '../agent/agent.types';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { displayHost, presentCert } from './present';
import { Actor, hasIssuedCert, SiteKind, SiteRecord, SitesService } from './sites.service';

const SSL_TIMEOUT = 300_000;
const DAY = 86_400_000;
export const EXPIRING_DAYS = 14;
/** Certbot varsayılanı gibi, süresine 30 gün kala yenileme denenir. */
const RENEW_BEFORE_DAYS = 30;
const RENEW_RETRY_MS = 12 * 3_600_000;
const CHECK_INTERVAL_MS = 6 * 3_600_000;

export function statusFromInfo(info: CertInfo, now = Date.now()): SslStatus {
  if (!info.exists) return SslStatus.FAILED;
  const exp = new Date(info.notAfter).getTime();
  if (exp <= now) return SslStatus.EXPIRED;
  if (exp - now <= EXPIRING_DAYS * DAY) return SslStatus.EXPIRING;
  return SslStatus.ACTIVE;
}

@Injectable()
export class SslService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SslService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly sites: SitesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    const run = () => this.refreshAll().catch((e: Error) => this.logger.warn(`SSL kontrolü başarısız: ${e.message}`));
    setTimeout(run, 30_000).unref();
    this.timer = setInterval(run, CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** SSL sayfası: tüm siteler ve sertifika durumları. */
  async list() {
    const [domains, subs] = await Promise.all([
      this.prisma.domain.findMany({ include: { certificate: true }, orderBy: { name: 'asc' } }),
      this.prisma.subdomain.findMany({ include: { certificate: true }, orderBy: { fqdn: 'asc' } }),
    ]);
    const items = [
      ...domains.map((d) => ({ kind: 'domain' as const, id: d.id, hostname: d.name, displayName: displayHost(d.name), siteStatus: d.status, sslStatus: d.sslStatus, forceHttps: d.forceHttps, certificate: presentCert(d.certificate) })),
      ...subs.map((s) => ({ kind: 'subdomain' as const, id: s.id, hostname: s.fqdn, displayName: displayHost(s.fqdn), siteStatus: s.status, sslStatus: s.sslStatus, forceHttps: s.forceHttps, certificate: presentCert(s.certificate) })),
    ];
    return { items, settings: await this.settings.get('ssl.general') };
  }

  async precheck(kind: SiteKind, id: string) {
    const site = await this.sites.load(kind, id);
    return { results: await this.sites.checkDns(site) };
  }

  async issue(kind: SiteKind, id: string, actor: Actor) {
    const site = await this.sites.load(kind, id);
    const sslSettings = await this.settings.get('ssl.general');
    if (!sslSettings.email) {
      throw new AppError('VALIDATION_ERROR', "Let's Encrypt için e-posta adresi gerekli. Ayarlar > SSL bölümünden ekleyin.");
    }
    if (site.status === 'DISABLED') throw new AppError('VALIDATION_ERROR', 'Devre dışı sitede SSL oluşturulamaz; önce siteyi etkinleştirin.');

    return this.sites.run(site, 'ssl.issue', actor, async () => {
      // 1) Ön kontrol: HTTP-01 doğrulaması bu sunucuya ulaşmalı. (DNS uyuşmazlığı CDN/proxy durumunda uyarıdır.)
      const checks = await this.sites.checkDns(site);
      const failing = checks.filter((c) => !c.httpOk);
      if (failing.length > 0) {
        throw new AppError(
          'VALIDATION_ERROR',
          `SSL ön kontrolü başarısız: ${failing.map((f) => `${displayHost(f.name)}: ${f.dnsOk ? f.httpError : (f.dnsError ?? f.httpError)}`).join(' | ')}`,
          { checks },
        );
      }

      const force = !!site.certificate?.staging && !sslSettings.staging;
      await this.setSiteSsl(site, SslStatus.PENDING);
      let info: CertInfo;
      try {
        info = await this.agent.call(
          'ssl.issue',
          { name: site.hostname, names: site.serverNames, email: sslSettings.email, staging: sslSettings.staging, force },
          { timeoutMs: SSL_TIMEOUT },
        );
      } catch (err) {
        await this.upsertCert(site, { status: SslStatus.FAILED, lastError: (err as Error).message });
        await this.setSiteSsl(site, hasIssuedCert(site.certificate) ? (site.certificate!.status as SslStatus) : SslStatus.FAILED);
        throw err;
      }

      const cert = await this.upsertCert(site, this.certData(info));
      // 2) Nginx'e HTTPS ekle. İlk kurulumda HTTPS yönlendirmesi varsayılan olarak açılır.
      const firstIssue = !hasIssuedCert(site.certificate);
      const forceHttps = firstIssue ? true : site.forceHttps;
      await this.sites.apply({ ...site, certificate: cert }, { ssl: true, forceHttps }, { forceHttps, sslStatus: cert.status });
      return presentCert(cert);
    });
  }

  async renew(kind: SiteKind, id: string, actor: Actor) {
    const site = await this.sites.load(kind, id);
    if (!hasIssuedCert(site.certificate)) throw new AppError('VALIDATION_ERROR', 'Bu site için oluşturulmuş bir sertifika yok.');
    return this.sites.run(site, 'ssl.renew', actor, async () => {
      try {
        const info = await this.agent.call('ssl.renew', { name: site.hostname, force: true }, { timeoutMs: SSL_TIMEOUT });
        const cert = await this.upsertCert(site, { ...this.certData(info), lastRenewAttemptAt: new Date() });
        await this.setSiteSsl(site, cert.status);
        return presentCert(cert);
      } catch (err) {
        await this.upsertCert(site, { lastError: (err as Error).message, lastRenewAttemptAt: new Date() });
        throw err;
      }
    });
  }

  async remove(kind: SiteKind, id: string, actor: Actor) {
    const site = await this.sites.load(kind, id);
    if (!site.certificate) throw new AppError('NOT_FOUND', 'Bu site için sertifika yok.');
    return this.sites.run(site, 'ssl.delete', actor, async () => {
      // Önce Nginx'ten HTTPS'i kaldır (silinecek dosyalara referans kalmasın), sonra sertifikayı sil.
      await this.sites.apply(site, { ssl: false }, { forceHttps: false, hsts: false, sslStatus: SslStatus.NONE });
      await this.agent.call('ssl.delete', { name: site.hostname }, { timeoutMs: SSL_TIMEOUT });
      await this.prisma.certificate.delete({ where: { id: site.certificate!.id } });
      return { ok: true };
    });
  }

  async setAutoRenew(kind: SiteKind, id: string, autoRenew: boolean) {
    const site = await this.sites.load(kind, id);
    if (!site.certificate) throw new AppError('NOT_FOUND', 'Bu site için sertifika yok.');
    const cert = await this.prisma.certificate.update({ where: { id: site.certificate.id }, data: { autoRenew } });
    return presentCert(cert);
  }

  /** Sertifika bilgilerini agent'tan tazeler; süresi yaklaşanları yenilemeyi dener. */
  async refreshAll(): Promise<void> {
    const certs = await this.prisma.certificate.findMany({ where: { issuedAt: { not: null } } });
    const { autoRenew: globalAuto } = await this.settings.get('ssl.general');
    for (const cert of certs) {
      try {
        let info = await this.agent.call('ssl.info', { name: cert.hostname });
        const due = info.exists && new Date(info.notAfter).getTime() - Date.now() <= RENEW_BEFORE_DAYS * DAY;
        const recentlyTried = cert.lastRenewAttemptAt && Date.now() - cert.lastRenewAttemptAt.getTime() < RENEW_RETRY_MS;
        if (globalAuto && cert.autoRenew && due && !recentlyTried) {
          try {
            info = await this.agent.call('ssl.renew', { name: cert.hostname, force: false }, { timeoutMs: SSL_TIMEOUT });
            await this.audit.record({ action: 'ssl.auto-renew', status: AuditStatus.SUCCESS, target: cert.hostname });
          } catch (err) {
            await this.prisma.certificate.update({ where: { id: cert.id }, data: { lastError: (err as Error).message } });
            await this.audit.record({ action: 'ssl.auto-renew', status: AuditStatus.FAILURE, target: cert.hostname, message: (err as Error).message });
          }
          await this.prisma.certificate.update({ where: { id: cert.id }, data: { lastRenewAttemptAt: new Date() } });
        }
        const data = info.exists ? this.certData(info) : { status: SslStatus.FAILED, lastError: 'Sertifika dosyaları sunucuda bulunamadı.' };
        const updated = await this.prisma.certificate.update({ where: { id: cert.id }, data: { ...data, lastCheckedAt: new Date() } });
        await this.syncSiteStatus(updated);
      } catch (err) {
        this.logger.warn(`Sertifika kontrol edilemedi (${cert.hostname}): ${(err as Error).message}`);
      }
    }
  }

  private certData(info: CertInfo) {
    return {
      names: info.names,
      issuer: info.issuer,
      staging: info.staging,
      issuedAt: new Date(info.notBefore),
      expiresAt: new Date(info.notAfter),
      status: statusFromInfo(info),
      lastError: null,
      lastCheckedAt: new Date(),
    };
  }

  private async upsertCert(site: SiteRecord, data: Partial<Omit<Certificate, 'id' | 'names'>> & { names?: string[] }): Promise<Certificate> {
    const link = site.kind === 'domain' ? { domainId: site.id } : { subdomainId: site.id };
    return this.prisma.certificate.upsert({
      where: { hostname: site.hostname },
      create: { hostname: site.hostname, ...link, names: data.names ?? site.serverNames, status: SslStatus.PENDING, ...data },
      update: data,
    });
  }

  private async setSiteSsl(site: SiteRecord, sslStatus: SslStatus): Promise<void> {
    await this.sites.save(site.kind, site.id, { sslStatus });
  }

  private async syncSiteStatus(cert: Certificate): Promise<void> {
    if (cert.domainId) await this.prisma.domain.update({ where: { id: cert.domainId }, data: { sslStatus: cert.status } });
    if (cert.subdomainId) await this.prisma.subdomain.update({ where: { id: cert.subdomainId }, data: { sslStatus: cert.status } });
  }
}
