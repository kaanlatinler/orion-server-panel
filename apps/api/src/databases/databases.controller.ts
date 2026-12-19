import { Body, Controller, Delete, Get, Param, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import { AppError } from '../common/app-error';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { DatabasesService } from './databases.service';

const dbName = z.string().regex(/^[A-Za-z0-9_]{1,64}$/, 'Veritabanı adı yalnızca harf, rakam ve _ içerebilir (en fazla 64 karakter).');
const username = z.string().regex(/^[A-Za-z0-9_]{1,32}$/, 'Kullanıcı adı yalnızca harf, rakam ve _ içerebilir (en fazla 32 karakter).');
const host = z
  .string()
  .regex(/^(localhost|127\.0\.0\.1|::1|%|[0-9]{1,3}(\.([0-9]{1,3}|%)){0,3}(\.%)?)$/, 'Bağlantı adresi localhost, 127.0.0.1, % veya bir IP olmalı.')
  .default('localhost');
const password = z
  .string()
  .min(8, 'Parola en az 8 karakter olmalı.')
  .max(128)
  .regex(/^[\x21-\x7e]+$/, 'Parola boşluk ve Türkçe karakter içermemeli (yazdırılabilir ASCII).');
const charset = z.enum(['utf8mb4', 'utf8mb3', 'latin1']).default('utf8mb4');
const collation = z.string().regex(/^[a-z0-9_]{1,64}$/).optional();

const createDbSchema = z
  .object({
    name: dbName,
    charset,
    collation,
    user: z.object({ username, host, password }).strict().optional(),
  })
  .strict()
  .refine((v) => !v.collation || v.collation.startsWith(`${v.charset}_`), { message: 'Collation seçilen karakter setiyle uyumlu olmalı.', path: ['collation'] });
const userSchema = z.object({ username, host, password }).strict();
const userRefSchema = z.object({ username, host }).strict();
const passwordSchema = z.object({ host, password }).strict();
const grantSchema = z.object({ username, host, database: dbName, level: z.enum(['ALL', 'READ']) }).strict();
const revokeSchema = z.object({ username, host, database: dbName }).strict();

@Controller('databases')
export class DatabasesController {
  constructor(
    private readonly dbs: DatabasesService,
    private readonly agent: AgentClient,
  ) {}

  // ------------------------------------------------------------ kullanıcılar

  @Post('users')
  createUser(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return this.dbs.createUser(parseBody(userSchema, body), { auth, ip });
  }

  @Post('users/adopt')
  adoptUser(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(userRefSchema, body);
    return this.dbs.adoptUser(b.username, b.host, { auth, ip });
  }

  @Post('users/delete')
  @RequireReauth()
  dropUser(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(userRefSchema, body);
    return this.dbs.dropUser(b.username, b.host, { auth, ip });
  }

  @Post('users/:username/password')
  setPassword(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('username') user: string, @Body() body: unknown) {
    const b = parseBody(passwordSchema, body);
    return this.dbs.setPassword(parseBody(username, user), b.host, b.password, { auth, ip });
  }

  @Post('grants')
  grant(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return this.dbs.grant(parseBody(grantSchema, body), { auth, ip });
  }

  @Post('grants/revoke')
  revoke(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return this.dbs.revoke(parseBody(revokeSchema, body), { auth, ip });
  }

  // ------------------------------------------------------------ veritabanları

  @Get()
  overview() {
    return this.dbs.overview();
  }

  @Post()
  create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return this.dbs.createDatabase(parseBody(createDbSchema, body), { auth, ip });
  }

  @Post(':name/adopt')
  adopt(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('name') name: string) {
    return this.dbs.adoptDatabase(parseBody(dbName, name), { auth, ip });
  }

  @Delete(':name')
  @RequireReauth()
  drop(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('name') name: string) {
    return this.dbs.dropDatabase(parseBody(dbName, name), { auth, ip });
  }

  @Get(':name/export')
  async export(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('name') name: string, @Res() res: Response) {
    const n = parseBody(dbName, name);
    await this.dbs.requireManagedDb(n);
    const r = await this.dbs.run('database.export', n, { auth, ip }, () => this.agent.call('db.export', { name: n }, { timeoutMs: 2 * 60 * 60_000 }));
    const cleanup = () => void unlink(r.file).catch(() => undefined);
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Length', String(r.size));
    res.setHeader('Content-Disposition', `attachment; filename="${r.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`);
    res.setHeader('Cache-Control', 'no-store');
    const stream = createReadStream(r.file);
    stream.on('error', () => {
      cleanup();
      res.destroy();
    });
    res.on('close', cleanup);
    stream.pipe(res);
  }

  @Post(':name/import')
  @UseInterceptors(FileInterceptor('file'))
  async import(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('name') name: string, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new AppError('VALIDATION_ERROR', 'SQL dosyası seçilmedi.');
    try {
      const n = parseBody(dbName, name);
      await this.dbs.requireManagedDb(n);
      if (!/\.sql$/i.test(file.originalname)) throw new AppError('VALIDATION_ERROR', 'Yalnızca .sql dosyaları içe aktarılabilir.');
      return await this.dbs.run('database.import', n, { auth, ip }, () => this.agent.call('db.import', { name: n, source: file.path }, { timeoutMs: 2 * 60 * 60_000 }), {
        fileName: file.originalname.slice(0, 200),
        size: file.size,
      });
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }

}
