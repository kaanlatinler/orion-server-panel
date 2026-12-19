import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import { AppError } from '../common/app-error';
import { parseBody } from '../common/zod';
import { displayHost } from '../hosting/present';
import { SitesService, type SiteKind } from '../hosting/sites.service';
import { PrismaService } from '../prisma/prisma.service';
import { dropEmpty, fileQuerySchema, journalQuerySchema } from './log-query';

const idSchema = z.string().regex(/^c[a-z0-9]{20,32}$/, 'Geçersiz kimlik.');
const kindSchema = z.enum(['domain', 'subdomain']);
const fileSchema = z.enum(['access', 'error', 'php', 'app']);

export type SiteLogSource = 'access' | 'error' | 'php' | 'app';

@Controller('logs')
export class LogsController {
  constructor(
    private readonly agent: AgentClient,
    private readonly sites: SitesService,
    private readonly prisma: PrismaService,
  ) {}

  /** Log ekranında seçilebilecek kaynaklar: siteler (ve hangi logları olduğu). */
  @Get('sources')
  async sources() {
    const include = { website: { select: { type: true, application: { select: { id: true } } } } } as const;
    const [domains, subs] = await Promise.all([
      this.prisma.domain.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, ...include } }),
      this.prisma.subdomain.findMany({ orderBy: { fqdn: 'asc' }, select: { id: true, fqdn: true, ...include } }),
    ]);
    const files = (w: { type: string; application: { id: string } | null } | null): SiteLogSource[] => {
      const list: SiteLogSource[] = ['access', 'error'];
      if (w?.type === 'PHP') list.push('php');
      if (w?.application) list.push('app');
      return list;
    };
    return {
      sites: [
        ...domains.map((d) => ({ kind: 'domain' as const, id: d.id, hostname: d.name, displayName: displayHost(d.name), files: files(d.website) })),
        ...subs.map((s) => ({ kind: 'subdomain' as const, id: s.id, hostname: s.fqdn, displayName: displayHost(s.fqdn), files: files(s.website) })),
      ],
    };
  }

  /** Bir sitenin log dosyası (access/error/php) veya uygulama günlüğü (app). */
  @Get('site/:kind/:id/:file')
  async siteLog(@Param('kind') kind: string, @Param('id') id: string, @Param('file') file: string, @Query() query: unknown) {
    const site = await this.sites.load(parseBody(kindSchema, kind) as SiteKind, parseBody(idSchema, id));
    const f = parseBody(fileSchema, file);
    if (f === 'app') {
      if (!site.website?.application) throw new AppError('NOT_FOUND', 'Bu sitede çalışan bir uygulama yok.');
      const q = parseBody(journalQuerySchema, dropEmpty(query));
      return { kind: 'journal' as const, ...(await this.agent.call('app.journal', { host: site.hostname, ...q })) };
    }
    if (f === 'php' && site.website?.type !== 'PHP') throw new AppError('NOT_FOUND', 'Bu site PHP kullanmıyor.');
    const q = parseBody(fileQuerySchema, dropEmpty(query));
    return { kind: 'file' as const, ...(await this.agent.call('site.logs', { name: site.hostname, rootPath: site.rootPath, file: f, ...q })) };
  }
}
