import { Injectable, Logger } from '@nestjs/common';
import { AgentClient } from '../agent/agent.client';
import type { ExternalSite } from '../agent/agent.types';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { Actor } from '../common/types';
import { SettingsService } from '../settings/settings.service';
import { displayHost } from './present';
import { KeyedLock } from './keyed-lock';
import { ServerAddressService } from './server-address.service';

const SSL_TIMEOUT = 300_000;

export interface ExternalSiteItem extends ExternalSite {
  displayName: string;
  /** Bağlı systemd servisinin durumu (servis izin listesinde ise). */
  serviceState: string | null;
  certDaysLeft: number | null;
}

/**
 * Panel dışında kurulmuş siteler. Kaynak her zaman Nginx yapılandırmasının kendisidir; veritabanına
 * kopyalanmaz. Düzenlemeler yalnızca ilgili satırları değiştirir, dosya yeniden üretilmez; agent her
 * değişiklikten önce dosyayı yedekler ve "nginx -t" başarısızsa geri alır.
 */
@Injectable()
export class ExternalSitesService {
  private readonly log = new Logger(ExternalSitesService.name);

  constructor(
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly addresses: ServerAddressService,
    private readonly lock: KeyedLock,
  ) {}

  async list(): Promise<ExternalSiteItem[]> {
    const sites = await this.agent.call('site.external.list', {}, { timeoutMs: 60_000 });
    const states = new Map<string, string>();
    try {
      for (const s of await this.agent.call('service.list', {})) states.set(s.name.replace(/\.service$/, ''), s.activeState);
    } catch (err) {
      this.log.warn(`Servis durumları alınamadı: ${(err as Error).message}`);
    }
    const now = Date.now();
    return sites.map((s) => ({
      ...s,
      displayName: displayHost(s.hostname),
      serviceState: s.service ? (states.get(s.service) ?? null) : null,
      certDaysLeft: s.certNotAfter ? Math.floor((new Date(s.certNotAfter).getTime() - now) / 86_400_000) : null,
    }));
  }

  async find(hostname: string): Promise<ExternalSite> {
    const site = (await this.agent.call('site.external.list', {}, { timeoutMs: 60_000 })).find((s) => s.hostname === hostname);
    if (!site) throw new AppError('NOT_FOUND', `${displayHost(hostname)} sunucuda bulunamadı.`);
    return site;
  }

  /** Verilen adlardan biri Nginx'te panel dışında zaten tanımlıysa hata verir (çift tanım olmasın). */
  async assertFree(names: string[]): Promise<void> {
    const sites = await this.agent.call('site.external.list', {}, { timeoutMs: 60_000 });
    for (const s of sites) {
      const hit = names.find((n) => s.enabled && (s.hostname === n || s.aliases.includes(n)));
      if (hit) {
        throw new AppError('CONFLICT', `${displayHost(hit)} sunucuda zaten yayında (${s.configFile}). Listeden düzenleyebilirsiniz; üzerine yazılmadı.`);
      }
    }
  }

  private run<T>(action: string, hostname: string, actor: Actor, fn: () => Promise<T>, metadata?: Record<string, unknown>) {
    return this.lock.run(hostname, () => this.audit.run(action, hostname, actor, fn, metadata));
  }

  update(hostname: string, input: { root?: string; aliases?: string[] }, actor: Actor) {
    return this.run('external-site.update', hostname, actor, () => this.agent.call('site.external.update', { hostname, ...input }, { timeoutMs: 60_000 }), { changes: input });
  }

  /** Yalnızca Nginx tanımını kaldırır; site dosyaları, sertifika ve servis yerinde kalır. */
  remove(hostname: string, actor: Actor) {
    return this.run('external-site.remove', hostname, actor, () => this.agent.call('site.external.remove', { hostname }, { timeoutMs: 60_000 }));
  }

  async precheck(hostname: string) {
    const expectedIps = await this.addresses.expectedIps();
    if (expectedIps.length === 0) throw new AppError('VALIDATION_ERROR', 'Sunucunun IP adresi belirlenemedi. Ayarlar > Genel bölümünden genel IP girin.');
    return { results: await this.agent.call('site.external.ssl.precheck', { hostname, expectedIps }, { timeoutMs: 60_000 }) };
  }

  async issue(hostname: string, forceHttps: boolean, actor: Actor) {
    const { email, staging } = await this.settings.get('ssl.general');
    if (!email) throw new AppError('VALIDATION_ERROR', "Let's Encrypt için e-posta adresi gerekli. Ayarlar > SSL bölümünden ekleyin.");
    const { results } = await this.precheck(hostname);
    const failing = results.filter((r) => !r.httpOk);
    if (failing.length) {
      throw new AppError('VALIDATION_ERROR', `SSL ön kontrolü başarısız: ${failing.map((f) => `${displayHost(f.name)}: ${f.dnsOk ? f.httpError : (f.dnsError ?? f.httpError)}`).join(' | ')}`);
    }
    return this.run('external-site.ssl.issue', hostname, actor, () => this.agent.call('site.external.ssl.issue', { hostname, email, staging, forceHttps }, { timeoutMs: SSL_TIMEOUT }));
  }

  attach(hostname: string, name: string, forceHttps: boolean, actor: Actor) {
    return this.run('external-site.ssl.attach', hostname, actor, () => this.agent.call('cert.attach', { hostname, name, forceHttps }, { timeoutMs: 60_000 }), { certificate: name });
  }
}
