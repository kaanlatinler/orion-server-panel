import { Body, Controller, Get, Param, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { posix } from 'node:path';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import type { FsParams } from '../agent/agent.types';
import { AppError } from '../common/app-error';
import { ClientIp, CurrentAuth } from '../common/decorators';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { displayHost } from '../hosting/present';
import { SitesService, type SiteKind, type SiteRecord } from '../hosting/sites.service';
import { PrismaService } from '../prisma/prisma.service';

const idSchema = z.string().regex(/^c[a-z0-9]{20,32}$/, 'Geçersiz kimlik.');
const kindSchema = z.enum(['domain', 'subdomain']);

/** Göreli yol. Asıl normalleştirme ve hapsetme agent'ta yapılır; burada bariz hatalar erken reddedilir. */
const relPath = z
  .string()
  .max(4096)
  .refine((v) => !/[\x00-\x1f\x7f\\]/.test(v), 'Yol geçersiz karakter içeriyor.')
  .refine((v) => !v.split('/').includes('..'), 'Üst dizine (..) çıkılamaz.');
const name = z
  .string()
  .trim()
  .min(1, 'Ad gerekli.')
  .max(255)
  .refine((v) => !/[/\x00-\x1f\x7f\\]/.test(v) && v !== '.' && v !== '..', 'Ad / içeremez.');

const writeSchema = z.object({ path: relPath, content: z.string().max(2 * 1024 * 1024, 'Dosya en fazla 2 MB olabilir.'), create: z.boolean().default(false) }).strict();
const createSchema = z.object({ dir: relPath, name, type: z.enum(['file', 'dir']) }).strict();
const deleteSchema = z.object({ paths: z.array(relPath).min(1).max(1000) }).strict();
const renameSchema = z.object({ path: relPath, to: relPath }).strict();
const zipSchema = z.object({ paths: z.array(relPath).min(1).max(1000), to: relPath }).strict();
const unzipSchema = z.object({ path: relPath, to: relPath.optional() }).strict();
const uploadQuery = z.object({ path: relPath.default(''), extract: z.enum(['0', '1']).default('0') });

@Controller('files')
export class FilesController {
  constructor(
    private readonly agent: AgentClient,
    private readonly sites: SitesService,
    private readonly prisma: PrismaService,
  ) {}

  /** Dosya yöneticisinde açılabilecek siteler. */
  @Get('sites')
  async list() {
    const [domains, subs] = await Promise.all([
      this.prisma.domain.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, rootPath: true, documentRoot: true } }),
      this.prisma.subdomain.findMany({ orderBy: { fqdn: 'asc' }, select: { id: true, fqdn: true, rootPath: true, documentRoot: true } }),
    ]);
    return {
      items: [
        ...domains.map((d) => ({ kind: 'domain' as const, id: d.id, hostname: d.name, displayName: displayHost(d.name), rootPath: d.rootPath, documentRoot: d.documentRoot })),
        ...subs.map((s) => ({ kind: 'subdomain' as const, id: s.id, hostname: s.fqdn, displayName: displayHost(s.fqdn), rootPath: s.rootPath, documentRoot: s.documentRoot })),
      ],
    };
  }

  private async site(kind: string, id: string): Promise<SiteRecord> {
    return this.sites.load(parseBody(kindSchema, kind) as SiteKind, parseBody(idSchema, id));
  }

  private base(site: SiteRecord): Pick<FsParams, 'name' | 'rootPath'> {
    return { name: site.hostname, rootPath: site.rootPath };
  }

  /** Değişiklik yapan dosya işlemleri audit loguna yazılır. */
  private mutate<T>(site: SiteRecord, action: string, auth: AuthContext, ip: string, metadata: Record<string, unknown>, fn: () => Promise<T>) {
    return this.sites.run(site, `file.${action}`, { auth, ip }, fn, metadata as never);
  }

  @Get(':kind/:id/list')
  async listDir(@Param('kind') kind: string, @Param('id') id: string, @Query('path') path?: string) {
    const site = await this.site(kind, id);
    return this.agent.call('fs.list', { ...this.base(site), path: parseBody(relPath, path ?? '') });
  }

  @Get(':kind/:id/read')
  async read(@Param('kind') kind: string, @Param('id') id: string, @Query('path') path?: string) {
    const site = await this.site(kind, id);
    return this.agent.call('fs.read', { ...this.base(site), path: parseBody(relPath, path ?? '') });
  }

  @Put(':kind/:id/write')
  async write(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    const site = await this.site(kind, id);
    const b = parseBody(writeSchema, body);
    return this.mutate(site, 'write', auth, ip, { path: b.path, bytes: Buffer.byteLength(b.content) }, () =>
      this.agent.call('fs.write', { ...this.base(site), path: b.path, content: b.content, create: b.create }),
    );
  }

  @Post(':kind/:id/create')
  async create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    const site = await this.site(kind, id);
    const b = parseBody(createSchema, body);
    const path = posix.join(b.dir || '.', b.name);
    return this.mutate(site, b.type === 'dir' ? 'mkdir' : 'create', auth, ip, { path }, () =>
      b.type === 'dir'
        ? this.agent.call('fs.mkdir', { ...this.base(site), path })
        : this.agent.call('fs.write', { ...this.base(site), path, content: '', create: true }),
    );
  }

  @Post(':kind/:id/delete')
  async remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    const site = await this.site(kind, id);
    const b = parseBody(deleteSchema, body);
    return this.mutate(site, 'delete', auth, ip, { paths: b.paths.slice(0, 50) }, () =>
      this.agent.call('fs.delete', { ...this.base(site), path: '', paths: b.paths }, { timeoutMs: 11 * 60_000 }),
    );
  }

  @Post(':kind/:id/rename')
  async rename(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    const site = await this.site(kind, id);
    const b = parseBody(renameSchema, body);
    return this.mutate(site, 'rename', auth, ip, { from: b.path, to: b.to }, () => this.agent.call('fs.rename', { ...this.base(site), path: b.path, to: b.to }));
  }

  @Post(':kind/:id/zip')
  async zip(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    const site = await this.site(kind, id);
    const b = parseBody(zipSchema, body);
    return this.mutate(site, 'zip', auth, ip, { paths: b.paths.slice(0, 50), to: b.to }, () =>
      this.agent.call('fs.zip', { ...this.base(site), path: '', paths: b.paths, to: b.to }, { timeoutMs: 31 * 60_000 }),
    );
  }

  @Post(':kind/:id/unzip')
  async unzip(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    const site = await this.site(kind, id);
    const b = parseBody(unzipSchema, body);
    return this.mutate(site, 'unzip', auth, ip, { path: b.path, to: b.to }, () =>
      this.agent.call('fs.unzip', { ...this.base(site), path: b.path, to: b.to }, { timeoutMs: 31 * 60_000 }),
    );
  }

  @Get(':kind/:id/download')
  async download(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string, @Query('path') path: string | undefined, @Res() res: Response) {
    const site = await this.site(kind, id);
    const rel = parseBody(relPath, path ?? '');
    const r = await this.mutate(site, 'download', auth, ip, { path: rel }, () =>
      this.agent.call('fs.download', { ...this.base(site), path: rel }, { timeoutMs: 31 * 60_000 }),
    );
    const cleanup = () => void unlink(r.file).catch(() => undefined);
    const fallback = r.name.replace(/[^A-Za-z0-9._-]/g, '_') || 'dosya';
    res.setHeader('Content-Type', r.kind === 'zip' ? 'application/zip' : 'application/octet-stream');
    res.setHeader('Content-Length', String(r.size));
    res.setHeader('Content-Disposition', `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(r.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const stream = createReadStream(r.file);
    stream.on('error', () => {
      cleanup();
      res.destroy();
    });
    res.on('close', cleanup);
    stream.pipe(res);
  }

  @Post(':kind/:id/upload')
  @UseInterceptors(FileInterceptor('file'))
  async upload(
    @CurrentAuth() auth: AuthContext,
    @ClientIp() ip: string,
    @Param('kind') kind: string,
    @Param('id') id: string,
    @Query() query: unknown,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new AppError('VALIDATION_ERROR', 'Dosya seçilmedi.');
    try {
      const site = await this.site(kind, id);
      const q = parseBody(uploadQuery, query);
      const original = Buffer.from(file.originalname, 'latin1').toString('utf8');
      const fileName = posix.basename(original.replace(/\\/g, '/'));
      if (!fileName || fileName === '.' || fileName === '..' || /[\x00-\x1f\x7f]/.test(fileName)) throw new AppError('VALIDATION_ERROR', 'Geçersiz dosya adı.');
      const dir = posix.normalize(q.path.replace(/^\/+/, '') || '.');
      if (dir === '.' || dir === 'logs' || dir.startsWith('logs/')) {
        throw new AppError('VALIDATION_ERROR', 'Site kök dizinine ve logs dizinine dosya yüklenemez; bir alt klasör açın.');
      }
      const isZip = q.extract === '1' && /\.zip$/i.test(fileName);
      const result = await this.mutate(site, 'upload', auth, ip, { fileName, dir, size: file.size, extracted: isZip }, () =>
        this.agent.call(
          'site.upload',
          {
            name: site.hostname,
            rootPath: site.rootPath,
            dest: posix.join(site.rootPath, dir),
            source: file.path,
            kind: isZip ? 'zip' : 'file',
            fileName: isZip ? undefined : fileName,
            stripTop: false,
          },
          { timeoutMs: 30 * 60_000 },
        ),
      );
      return { ...result, extracted: isZip, dir };
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }
}
