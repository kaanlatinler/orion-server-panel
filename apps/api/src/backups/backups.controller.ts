import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { BackupKind, BackupTrigger, JobStatus, type Backup } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import { AuditService } from '../audit/audit.service';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import { absPath } from '../common/paths';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { displayHost } from '../hosting/present';
import { PrismaService } from '../prisma/prisma.service';
import { agentKind, BackupsService } from './backups.service';

const idSchema = z.string().regex(/^c[a-z0-9]{20,32}$/, 'Geçersiz kimlik.');
const note = z.string().trim().max(255).optional();
const engine = z.enum(['mysql', 'postgres']).default('mysql');
const dbName = z.string().min(1).max(80).refine((v) => !/[\x00-\x1f\x7f/\\'"`;]/.test(v), 'Geçersiz veritabanı adı.');
const createSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('site'), siteKind: z.enum(['domain', 'subdomain']), siteId: idSchema, note }).strict(),
  z.object({ type: z.literal('external'), hostname: z.string().min(1).max(253), note }).strict(),
  z.object({ type: z.literal('path'), path: absPath, note }).strict(),
  z.object({ type: z.literal('database'), engine, name: dbName, note }).strict(),
  z.object({ type: z.literal('config'), note }).strict(),
]);
const restoreSchema = z.object({ part: z.enum(['nginx', 'ssl', 'php']).optional() }).strict();
const foundSchema = z.object({ path: absPath }).strict();
const foundRestoreSchema = z.object({ path: absPath, engine, database: dbName }).strict();
const foundExtractSchema = z.object({ path: absPath, to: absPath }).strict();
const listQuery = z.object({
  kind: z.enum(['FILES', 'DATABASE', 'CONFIG']).optional(),
  target: z.string().max(255).optional(),
});

function present(b: Backup) {
  return {
    id: b.id,
    kind: b.kind,
    target: b.target,
    displayTarget: b.kind === BackupKind.FILES && b.siteKind !== 'path' ? displayHost(b.target) : b.target,
    engine: b.engine,
    sourcePath: b.sourcePath,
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
  const base = b.kind === BackupKind.CONFIG ? 'sunucu-yapilandirmasi' : b.target.replace(/^\/+/, '').replace(/[^A-Za-z0-9._-]/g, '_');
  return b.kind === BackupKind.DATABASE ? `${base}-${stamp}.sql.gz` : `${base}-${stamp}.tar.gz`;
}

@Controller('backups')
export class BackupsController {
  constructor(
    private readonly backups: BackupsService,
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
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
    return { items: items.map(present), totalBytes, restores: await this.backups.restores() };
  }

  /** Yedeklenebilecek hedefler: tüm siteler (panel dışındakiler dahil), veritabanları ve yapılandırma bölümleri. */
  @Get('targets')
  async targets() {
    const t = await this.backups.targets();
    return {
      sites: [
        ...t.domains.map((d) => ({ siteKind: 'domain' as const, siteId: d.id, hostname: d.name, displayName: displayHost(d.name) })),
        ...t.subs.map((s) => ({ siteKind: 'subdomain' as const, siteId: s.id, hostname: s.fqdn, displayName: displayHost(s.fqdn) })),
      ],
      external: t.external.map((s) => ({ ...s, displayName: displayHost(s.hostname) })),
      databases: t.databases,
      configParts: t.configParts,
    };
  }

  // ------------------------------------------------------------ sunucuda bulunan yedekler

  @Get('found')
  async found() {
    return { items: await this.agent.call('backup.found.list', {}, { timeoutMs: 60_000 }) };
  }

  @Post('found/check')
  @HttpCode(200)
  foundCheck(@Body() body: unknown) {
    return this.agent.call('backup.found.inspect', parseBody(foundSchema, body), { timeoutMs: 60 * 60_000 });
  }

  @RequireReauth()
  @Post('found/restore')
  @HttpCode(202)
  foundRestore(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return this.backups.restoreFound(parseBody(foundRestoreSchema, body), { auth, ip });
  }

  @RequireReauth()
  @Post('found/extract')
  @HttpCode(202)
  foundExtract(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return this.backups.extractFound(parseBody(foundExtractSchema, body), { auth, ip });
  }

  // ------------------------------------------------------------ panel yedekleri

  @Post()
  @HttpCode(202)
  async create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return present(await this.backups.create(parseBody(createSchema, body), BackupTrigger.MANUAL, { auth, ip }));
  }

  /** Yedekler parola ve özel anahtar içerebilir: indirme yeniden doğrulama ister ve kaydedilir. */
  @RequireReauth()
  @Get(':id/download')
  async download(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Res() res: Response) {
    const b = await this.backups.get(parseBody(idSchema, id));
    if (b.status !== JobStatus.SUCCEEDED) {
      res.status(409).json({ error: { code: 'CONFLICT', message: 'Yedek henüz tamamlanmadı.' } });
      return;
    }
    const stream = await this.audit.run('backup.download', b.target, { auth, ip }, () => this.agent.openBackup(agentKind(b.kind), b.id), { backupId: b.id });
    const name = fileName(b);
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    if (stream.headers['content-length']) res.setHeader('Content-Length', stream.headers['content-length']);
    res.setHeader('Cache-Control', 'no-store');
    stream.on('error', () => res.destroy());
    stream.on('aborted', () => res.destroy());
    stream.pipe(res);
    res.on('close', () => stream.destroy());
  }

  /** Geri yükleme öncesi güvenlik denetimi; hiçbir şeyi değiştirmez. */
  @Post(':id/check')
  @HttpCode(200)
  check(@Param('id') id: string) {
    return this.backups.check(parseBody(idSchema, id));
  }

  /** Geri yükleme mevcut dosyaların/verinin yerini alır: yeniden doğrulama ister. */
  @RequireReauth()
  @Post(':id/restore')
  @HttpCode(202)
  restore(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Body() body: unknown) {
    return this.backups.restore(parseBody(idSchema, id), parseBody(restoreSchema, body ?? {}).part, { auth, ip });
  }

  @RequireReauth()
  @Delete(':id')
  async remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    await this.backups.remove(parseBody(idSchema, id), { auth, ip });
    return { ok: true };
  }
}
