import { Injectable, Logger } from '@nestjs/common';
import { Prisma, SiteStatus } from '@prisma/client';
import { posix } from 'node:path';
import { AgentClient } from '../agent/agent.client';
import { AppError } from '../common/app-error';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { ExternalSitesService } from './external-sites.service';
import { normalizeLabel, resolveDocumentRoot } from './hostname';
import { displayHost, presentSiteBase } from './present';
import { Actor, SitesService } from './sites.service';

@Injectable()
export class SubdomainsService {
  private readonly logger = new Logger(SubdomainsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: SitesService,
    private readonly settings: SettingsService,
    private readonly agent: AgentClient,
    private readonly external: ExternalSitesService,
  ) {}

  async list(domainId?: string) {
    const rows = await this.prisma.subdomain.findMany({
      where: domainId ? { domainId } : undefined,
      orderBy: [{ domain: { name: 'asc' } }, { label: 'asc' }],
      include: { website: { include: { application: true } }, certificate: true, domain: { select: { id: true, name: true } } },
    });
    return rows.map((s) => ({ ...presentSiteBase(s, s.fqdn), label: s.label, domainId: s.domain.id, domainName: s.domain.name }));
  }

  async get(id: string) {
    const s = await this.prisma.subdomain.findUnique({ where: { id }, include: { website: { include: { application: true } }, certificate: true, domain: { select: { id: true, name: true } } } });
    if (!s) throw new AppError('NOT_FOUND', 'Alt alan adı bulunamadı.');
    return { ...presentSiteBase(s, s.fqdn), label: s.label, domainId: s.domain.id, domainName: s.domain.name };
  }

  async create(input: { domainId: string; label: string; documentRoot?: string }, actor: Actor) {
    const domain = await this.prisma.domain.findUnique({ where: { id: input.domainId } });
    if (!domain) throw new AppError('NOT_FOUND', 'Üst alan adı bulunamadı.');
    const label = normalizeLabel(input.label);
    const fqdn = `${label}.${domain.name}`;
    if (fqdn.length > 253) throw new AppError('VALIDATION_ERROR', 'Alan adı çok uzun.');
    if (label === 'www' && domain.withWww) {
      throw new AppError('CONFLICT', `www.${displayHost(domain.name)} zaten ana alan adıyla birlikte yayınlanıyor.`);
    }
    const [sub, dom] = await Promise.all([this.prisma.subdomain.findUnique({ where: { fqdn } }), this.prisma.domain.findUnique({ where: { name: fqdn } })]);
    if (sub || dom) throw new AppError('CONFLICT', `${displayHost(fqdn)} zaten ekli.`);

    await this.external.assertFree([fqdn]);

    const { defaultSiteRoot } = await this.settings.get('panel.general');
    const rootPath = posix.join(defaultSiteRoot, fqdn);
    const documentRoot = resolveDocumentRoot(rootPath, input.documentRoot ?? 'public_html');

    let created;
    try {
      created = await this.prisma.subdomain.create({ data: { domainId: domain.id, label, fqdn, rootPath, documentRoot, status: SiteStatus.PROVISIONING } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new AppError('CONFLICT', `${displayHost(fqdn)} zaten ekli.`);
      throw err;
    }
    const site = await this.sites.load('subdomain', created.id);
    try {
      await this.sites.run(site, 'subdomain.create', actor, () => this.sites.apply(site, { enabled: true }));
    } catch (err) {
      throw new AppError('AGENT_ERROR', `Alt alan adı kaydedildi ancak sunucuda yayınlanamadı: ${(err as Error).message}`, { subdomainId: created.id });
    }
    return this.get(created.id);
  }

  async remove(id: string, archiveFiles: boolean, actor: Actor) {
    const site = await this.sites.load('subdomain', id);
    const warnings: string[] = [];
    const r = await this.sites.run(site, 'subdomain.delete', actor, async () => {
      await this.sites.teardownWebsite(site);
      const res = await this.agent.call('site.remove', { name: site.hostname, rootPath: site.rootPath, archiveFiles });
      if (site.certificate) {
        try {
          await this.agent.call('ssl.delete', { name: site.hostname }, { timeoutMs: 300_000 });
        } catch (err) {
          this.logger.warn(`Sertifika silinemedi (${site.hostname}): ${(err as Error).message}`);
          warnings.push(`SSL sertifikası Certbot'tan silinemedi: ${(err as Error).message}`);
        }
      }
      await this.prisma.subdomain.delete({ where: { id } });
      return res;
    }, { archiveFiles });
    return { ok: true, archivedTo: r.archivedTo ?? null, warnings };
  }
}
