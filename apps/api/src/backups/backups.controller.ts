import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { BackupKind, BackupTrigger, JobStatus, type Backup } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { displayHost } from '../hosting/present';
import { PrismaService } from '../prisma/prisma.service';
import { agentKind, BackupsService } from './backups.service';

const idSchema = z.string().regex(/^c[a-z0-9]{20,32}$/, 'Geçersiz kimlik.');
const note = z.string().trim().max(255).optional();
const createSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('site'), siteKind: z.enum(['domain', 'subdomain']), siteId: idSchema, note }).strict(),
  z
    .object({ type: z.literal('database'), name: z.string().regex(/^[A-Za-z0-9_]{1,64}$/, 'Geçersiz veritabanı adı.'), note })
    .strict(),
]);
const listQuery = z.object({
  kind: z.enum(['FILES', 'DATABASE']).optional(),
  target: z.string().max(255).optional(),
});

function present(b: Backup) {
  return {
    id: b.id,
    kind: b.kind,
    target: b.target,
    displayTarget: b.kind === BackupKind.DATABASE ? b.target : displayHost(b.target),
    trigger: b.trigger,
    siteKind: b.siteKind,
    siteId: b.siteId,
    note: b.note,
    status: b.status,
    error: b.error,
    sizeBytes: b.sizeBytes === null ? null : Number(b.sizeBytes),
    sha256: b.sha256,
    createdAt: b.createdAt,
    finishedAt: b.finishedAt,
    restoredAt: b.restoredAt,
  };
}

function fileName(b: Backup): string {
  const d = b.createdAt;
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const base = b.target.replace(/[^A-Za-z0-9._-]/g, '_');
  return b.kind === BackupKind.DATABASE ? `${base}-${stamp}.sql.gz` : `${base}-${stamp}.tar.gz`;
}

@Controller('backups')
export class BackupsController {
  constructor(
    private readonly backups: BackupsService,
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
  ) {}

  @Get()
  async list(@Query() query: unknown) {
    const q = parseBody(listQuery, query);
    const items = await this.prisma.backup.findMany({
      where: { kind: q.kind, target: q.target || undefined },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const totalBytes = items.reduce((n, b) => n + (b.status === JobStatus.SUCCEEDED && b.sizeBytes ? Number(b.sizeBytes) : 0), 0);
    return { items: items.map(present), totalBytes, restores: this.backups.restoreStates() };
  }

  /** Yedeklenebilecek hedefler: siteler ve panelin yönettiği veritabanları. */
  @Get('targets')
  async targets() {
    const [domains, subs, dbs] = await Promise.all([
      this.prisma.domain.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      this.prisma.subdomain.findMany({ orderBy: { fqdn: 'asc' }, select: { id: true, fqdn: true } }),
      this.prisma.managedDatabase.findMany({ orderBy: { name: 'asc' }, select: { name: true } }),
    ]);
    return {
      sites: [
        ...domains.map((d) => ({ siteKind: 'domain' as const, siteId: d.id, hostname: d.name, displayName: displayHost(d.name) })),
        ...subs.map((s) => ({ siteKind: 'subdomain' as const, siteId: s.id, hostname: s.fqdn, displayName: displayHost(s.fqdn) })),
      ],
      databases: dbs.map((d) => d.name),
    };
  }

  @Post()
  @HttpCode(202)
  async create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return present(await this.backups.create(parseBody(createSchema, body), BackupTrigger.MANUAL, { auth, ip }));
  }

  @Get(':id/download')
  async download(@Param('id') id: string, @Res() res: Response) {
    const b = await this.backups.get(parseBody(idSchema, id));
    if (b.status !== JobStatus.SUCCEEDED) {
      res.status(409).json({ error: { code: 'CONFLICT', message: 'Yedek henüz tamamlanmadı.' } });
      return;
    }
    const stream = await this.agent.openBackup(agentKind(b.kind), b.id);
    const name = fileName(b);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    if (stream.headers['content-length']) res.setHeader('Content-Length', stream.headers['content-length']);
    res.setHeader('Cache-Control', 'no-store');
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  }

  /** Geri yükleme mevcut dosyaların/verinin yerini alır: yeniden doğrulama ister. */
  @RequireReauth()
  @Post(':id/restore')
  @HttpCode(202)
  restore(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    return this.backups.restore(parseBody(idSchema, id), { auth, ip });
  }

  @RequireReauth()
  @Delete(':id')
  async remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    await this.backups.remove(parseBody(idSchema, id), { auth, ip });
    return { ok: true };
  }
}
