import { Body, Controller, Get, HttpCode, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { unlink } from 'node:fs/promises';
import { posix } from 'node:path';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import { absPath } from '../common/paths';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';

const LONG = { timeoutMs: 2 * 60 * 60_000 };
const MB = 1024 * 1024;
const bool = z.enum(['0', '1']).default('0').transform((v) => v === '1');
const paths = z.array(absPath).min(1, 'Dosya seçilmedi.').max(1000);
const listQuery = z.object({
  path: absPath.default('/'),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  query: z.string().max(255).default(''),
  sort: z.enum(['name', 'size', 'modTime']).default('name'),
  desc: bool,
  hidden: bool,
});
const findQuery = z.object({ path: absPath, query: z.string().trim().min(2, 'En az 2 karakter yazın.').max(255) });
const readQuery = z.object({ path: absPath, offset: z.coerce.number().int().default(0), limit: z.coerce.number().int().min(0).max(2 * MB).default(0) });
const account = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\$?$/, 'Geçersiz kullanıcı veya grup adı.');
const writeSchema = z
  .object({
    path: absPath,
    content: z.string().max(2 * MB, 'Dosya en fazla 2 MB olabilir.'),
    sha256: z.string().regex(/^([a-f0-9]{64})?$/).default(''),
    create: z.boolean().default(false),
  })
  .strict();
const mkdirSchema = z.object({ path: absPath }).strict();
const deleteSchema = z.object({ paths, permanent: z.boolean().default(false) }).strict();
const moveSchema = z.object({ paths, to: absPath, overwrite: z.boolean().default(false) }).strict();
const chmodSchema = z.object({ paths, mode: z.string().regex(/^[0-7]{3,4}$/, 'İzin 644 veya 0755 biçiminde olmalı.'), recursive: z.boolean().default(false) }).strict();
const chownSchema = z
  .object({ paths, owner: account.optional(), group: account.optional(), recursive: z.boolean().default(false) })
  .strict()
  .refine((v) => v.owner || v.group, 'Sahip veya grup seçin.');
const zipSchema = z.object({ paths, to: absPath }).strict();
const unzipSchema = z.object({ path: absPath, to: absPath }).strict();
const uploadQuery = z.object({ dir: absPath, overwrite: bool });
const trashId = z.string().regex(/^[A-Za-z0-9-]{10,80}$/, 'Geçersiz kimlik.');

/**
 * Sunucu geneli dosya yöneticisi ("/" dahil). İşlemler agent'ta root yetkisiyle yürür: değiştiren her
 * uç nokta parola doğrulaması ister ve audit günlüğüne yazılır. Korunan yollar agent'ta uygulanır.
 */
@Controller('fs')
export class ServerFilesController {
  constructor(
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
  ) {}

  @Get('list')
  list(@Query() q: unknown) {
    return this.agent.call('rootfs.list', parseBody(listQuery, q), { timeoutMs: 60_000 });
  }

  @Get('find')
  find(@Query() q: unknown) {
    return this.agent.call('rootfs.find', parseBody(findQuery, q), { timeoutMs: 60_000 });
  }

  @Get('read')
  read(@Query() q: unknown) {
    return this.agent.call('rootfs.read', parseBody(readQuery, q), { timeoutMs: 60_000 });
  }

  @Get('accounts')
  accounts() {
    return this.agent.call('rootfs.accounts', {});
  }

  @Get('trash')
  async trash() {
    return { items: await this.agent.call('trash.list', {}, { timeoutMs: 60_000 }) };
  }

  @RequireReauth()
  @Post('write')
  @HttpCode(200)
  write(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(writeSchema, body);
    return this.audit.run(b.create ? 'fs.create' : 'fs.write', b.path, { auth, ip }, () => this.agent.call('rootfs.write', b, { timeoutMs: 60_000 }), { bytes: Buffer.byteLength(b.content) });
  }

  @RequireReauth()
  @Post('mkdir')
  @HttpCode(200)
  mkdir(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(mkdirSchema, body);
    return this.audit.run('fs.mkdir', b.path, { auth, ip }, () => this.agent.call('rootfs.mkdir', b));
  }

  @RequireReauth()
  @Post('delete')
  @HttpCode(200)
  remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(deleteSchema, body);
    return this.op('delete', b.paths, { auth, ip }, () => this.agent.call('rootfs.delete', b, LONG), { permanent: b.permanent });
  }

  @RequireReauth()
  @Post('move')
  @HttpCode(200)
  move(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(moveSchema, body);
    return this.op('move', b.paths, { auth, ip }, () => this.agent.call('rootfs.move', b, LONG), { to: b.to });
  }

  @RequireReauth()
  @Post('copy')
  @HttpCode(200)
  copy(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(moveSchema, body);
    return this.op('copy', b.paths, { auth, ip }, () => this.agent.call('rootfs.copy', b, LONG), { to: b.to });
  }

  @RequireReauth()
  @Post('chmod')
  @HttpCode(200)
  chmod(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(chmodSchema, body);
    return this.op('chmod', b.paths, { auth, ip }, () => this.agent.call('rootfs.chmod', b, LONG), { mode: b.mode, recursive: b.recursive });
  }

  @RequireReauth()
  @Post('chown')
  @HttpCode(200)
  chown(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(chownSchema, body);
    return this.op('chown', b.paths, { auth, ip }, () => this.agent.call('rootfs.chown', b, LONG), { owner: b.owner, group: b.group, recursive: b.recursive });
  }

  @RequireReauth()
  @Post('zip')
  @HttpCode(200)
  zip(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(zipSchema, body);
    return this.op('zip', b.paths, { auth, ip }, () => this.agent.call('rootfs.zip', b, LONG), { to: b.to });
  }

  @RequireReauth()
  @Post('unzip')
  @HttpCode(200)
  unzip(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(unzipSchema, body);
    return this.op('unzip', [b.path], { auth, ip }, () => this.agent.call('rootfs.unzip', b, LONG), { to: b.to });
  }

  @RequireReauth()
  @Get('download')
  async download(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Query('path') path: string | string[] | undefined, @Req() req: Request, @Res() res: Response) {
    const list = parseBody(paths, path === undefined ? [] : Array.isArray(path) ? path : [path]);
    const range = req.header('range');
    const stream = await this.op('download', list, { auth, ip }, () => this.agent.openRootDownload(list, range));
    const zipped = stream.headers['x-orion-kind'] === 'zip';
    const base = posix.basename(list.length === 1 ? list[0]! : posix.dirname(list[0]!)) || 'sunucu';
    const name = zipped ? `${base}.zip` : base;
    res.status(stream.statusCode ?? 200);
    res.setHeader('Content-Type', zipped ? 'application/zip' : 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    for (const h of ['content-length', 'content-range', 'accept-ranges'] as const) if (stream.headers[h]) res.setHeader(h, stream.headers[h] as string);
    stream.on('error', () => res.destroy());
    stream.on('aborted', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  @RequireReauth()
  @Post('upload')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file'))
  async upload(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Query() query: unknown, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new AppError('VALIDATION_ERROR', 'Dosya seçilmedi.');
    try {
      const q = parseBody(uploadQuery, query);
      const name = posix.basename(Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/\\/g, '/'));
      if (!name || name === '.' || name === '..' || /[\x00-\x1f\x7f]/.test(name)) throw new AppError('VALIDATION_ERROR', 'Geçersiz dosya adı.');
      return await this.op('upload', [posix.join(q.dir, name)], { auth, ip }, () => this.agent.call('rootfs.upload', { source: file.path, dir: q.dir, name, overwrite: q.overwrite }, LONG), { size: file.size, overwrite: q.overwrite });
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

  @RequireReauth()
  @Post('trash/restore')
  @HttpCode(200)
  trashRestore(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { id } = parseBody(z.object({ id: trashId }).strict(), body);
    return this.audit.run('fs.trash.restore', id, { auth, ip }, () => this.agent.call('trash.restore', { id }, LONG));
  }

  @RequireReauth()
  @Post('trash/purge')
  @HttpCode(200)
  trashPurge(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { ids } = parseBody(z.object({ ids: z.array(trashId).min(1).max(1000) }).strict(), body);
    return this.audit.run('fs.trash.purge', `${ids.length} öğe`, { auth, ip }, () => this.agent.call('trash.purge', { ids }, LONG), { ids: ids.slice(0, 50) });
  }

  private op<T>(action: string, list: string[], actor: { auth: AuthContext; ip: string }, fn: () => Promise<T>, metadata: Record<string, unknown> = {}) {
    return this.audit.run(`fs.${action}`, list.length === 1 ? list[0]! : `${list[0]} (+${list.length - 1})`, actor, fn, { ...metadata, ...(list.length > 1 ? { paths: list.slice(0, 50) } : {}) });
  }
}
