import { Injectable, Logger } from '@nestjs/common';
import { Prisma, SiteStatus } from '@prisma/client';
import { posix } from 'node:path';
import { AgentClient } from '../agent/agent.client';
import { AppError } from '../common/app-error';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { ExternalSitesService } from './external-sites.service';
import { normalizeHostname, normalizeLabel, resolveDocumentRoot } from './hostname';
import { displayHost, presentSiteBase } from './present';
import { Actor, SitesService } from './sites.service';

export interface CreateDomainInput {
  name: string;
  withWww: boolean;
  documentRoot?: string;
}

@Injectable()
export class DomainsService {
  private readonly logger = new Logger(DomainsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: SitesService,
    private readonly settings: SettingsService,
    private readonly agent: AgentClient,
    private readonly external: ExternalSitesService,
  ) {}

  async list() {
    const rows = await this.prisma.domain.findMany({
      orderBy: { createdAt: 'desc' },
      include: { website: { include: { application: true } }, certificate: true, _count: { select: { subdomains: true } } },
    });
    return rows.map((d) => ({ ...presentSiteBase(d, d.name), withWww: d.withWww, subdomainCount: d._count.subdomains }));
  }

  async get(id: string) {
    const d = await this.prisma.domain.findUnique({
      where: { id },
      include: { website: { include: { application: true } }, certificate: true, subdomains: { include: { website: { include: { application: true } }, certificate: true }, orderBy: { label: 'asc' } } },
    });
    if (!d) throw new AppError('NOT_FOUND', 'Alan adı bulunamadı.');
    return {
      ...presentSiteBase(d, d.name),
      withWww: d.withWww,
      subdomainCount: d.subdomains.length,
      subdomains: d.subdomains.map((s) => ({ ...presentSiteBase(s, s.fqdn), label: s.label, domainId: d.id, domainName: d.name })),
    };
  }

  /** Panel dışında kurulmuş bir alan adının altına yeni alt alan adı ekler; üst sitenin yapılandırmasına dokunulmaz. */
  async createUnderExternal(input: { parent: string; label: string; documentRoot?: string }, actor: Actor) {
    const parent = normalizeHostname(input.parent);
    const known = (await this.external.list()).some((s) => s.domain === parent || s.hostname === parent);
    if (!known) throw new AppError('NOT_FOUND', `${displayHost(parent)} sunucuda bulunamadı.`);
    return this.create({ name: `${normalizeLabel(input.label)}.${parent}`, withWww: false, documentRoot: input.documentRoot }, actor);
  }

  async create(input: CreateDomainInput, actor: Actor) {
    let name = normalizeHostname(input.name);
    let withWww = input.withWww;
    if (name.startsWith('www.') && name.split('.').length > 2) {
      name = name.slice(4);
      withWww = true;
    }

    const [existingDomain, existingSub, parents] = await Promise.all([
      this.prisma.domain.findUnique({ where: { name } }),
      this.prisma.subdomain.findUnique({ where: { fqdn: name } }),
      this.prisma.domain.findMany({ select: { name: true, withWww: true } }),
    ]);
    if (existingDomain) throw new AppError('CONFLICT', `${displayHost(name)} zaten ekli.`);
    if (existingSub) throw new AppError('CONFLICT', `${displayHost(name)} bir alt alan adı olarak zaten ekli.`);
    const parent = parents.find((p) => name.endsWith(`.${p.name}`));
    if (parent) {
      throw new AppError('VALIDATION_ERROR', `${displayHost(name)}, ekli olan ${displayHost(parent.name)} alan adının alt alan adı. Alt Alan Adları bölümünden ekleyin.`);
    }

    await this.external.assertFree(withWww ? [name, `www.${name}`] : [name]);

    const { defaultSiteRoot } = await this.settings.get('panel.general');
    const rootPath = posix.join(defaultSiteRoot, name);
    const documentRoot = resolveDocumentRoot(rootPath, input.documentRoot ?? 'public_html');

    let created;
    try {
      created = await this.prisma.domain.create({ data: { name, withWww, rootPath, documentRoot, status: SiteStatus.PROVISIONING } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new AppError('CONFLICT', `${displayHost(name)} zaten ekli.`);
      }
      throw err;
    }

    const site = await this.sites.load('domain', created.id);
    try {
      await this.sites.run(site, 'domain.create', actor, () => this.sites.apply(site, { enabled: true }));
    } catch (err) {
      throw new AppError(
        err instanceof AppError && err.code === 'CONFLICT' ? 'CONFLICT' : 'AGENT_ERROR',
        `Alan adı kaydedildi ancak sunucuda yayınlanamadı: ${(err as Error).message}`,
        { domainId: created.id },
      );
    }
    return this.get(created.id);
  }

  async update(id: string, input: { documentRoot?: string; forceHttps?: boolean; hsts?: boolean; withWww?: boolean }, actor: Actor) {
    if (input.withWww !== undefined) {
      const site = await this.sites.load('domain', id);
      const serverNames = input.withWww ? [site.hostname, `www.${site.hostname}`] : [site.hostname];
      if (input.withWww) {
        const conflict = await this.prisma.subdomain.findUnique({ where: { fqdn: `www.${site.hostname}` } });
        if (conflict) throw new AppError('CONFLICT', `www.${displayHost(site.hostname)} ayrı bir alt alan adı olarak ekli.`);
        await this.external.assertFree([`www.${site.hostname}`]);
      }
      await this.sites.run(site, 'domain.update', actor, () => this.sites.apply(site, { serverNames }, { withWww: input.withWww }), { withWww: input.withWww });
    }
    const { withWww: _ignored, ...rest } = input;
    if (Object.keys(rest).length > 0) await this.sites.update('domain', id, rest, actor);
    return this.get(id);
  }

  async remove(id: string, archiveFiles: boolean, actor: Actor) {
    const site = await this.sites.load('domain', id);
    const subCount = await this.prisma.subdomain.count({ where: { domainId: id } });
    if (subCount > 0) {
      throw new AppError('VALIDATION_ERROR', `Bu alan adına bağlı ${subCount} alt alan adı var. Önce alt alan adlarını silin.`);
    }
    const warnings: string[] = [];
    const result = await this.sites.run(site, 'domain.delete', actor, async () => {
      await this.sites.teardownWebsite(site);
      const r = await this.agent.call('site.remove', { name: site.hostname, rootPath: site.rootPath, archiveFiles });
      if (site.certificate) {
        try {
          await this.agent.call('ssl.delete', { name: site.hostname }, { timeoutMs: 300_000 });
        } catch (err) {
          this.logger.warn(`Sertifika silinemedi (${site.hostname}): ${(err as Error).message}`);
          warnings.push(`SSL sertifikası Certbot'tan silinemedi: ${(err as Error).message}`);
        }
      }
      await this.prisma.domain.delete({ where: { id } });
      return r;
    }, { archiveFiles });
    return { ok: true, archivedTo: result.archivedTo ?? null, warnings };
  }
}
