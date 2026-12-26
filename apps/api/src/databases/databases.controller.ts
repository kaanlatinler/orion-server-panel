import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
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

const engine = z.enum(['mysql', 'postgres']).default('mysql');
const engineQuery = z.object({ engine });
/** Yeni oluşturulan adlar. */
const newDbName = z.string().regex(/^[A-Za-z0-9_]{1,64}$/, 'Veritabanı adı yalnızca harf, rakam ve _ içerebilir (en fazla 64 karakter).');
const newUsername = z.string().regex(/^[A-Za-z0-9_]{1,63}$/, 'Kullanıcı adı yalnızca harf, rakam ve _ içerebilir.');
/** Sunucuda zaten var olan adlar (ör. "my-shop", "app.db"); agent SQL'e kaçışlayarak yazar. */
export const existingName = z
  .string()
  .min(1)
  .max(80)
  .refine((v) => !/[\x00-\x1f\x7f/\\'"`;]/.test(v) && !v.startsWith('-') && v.trim() === v, 'Geçersiz ad.');
const host = z
  .string()
  .regex(/^(|localhost|127\.0\.0\.1|::1|%|[0-9]{1,3}(\.([0-9]{1,3}|%)){0,3}(\.%)?)$/, 'Bağlantı adresi localhost, 127.0.0.1, % veya bir IP olmalı.')
  .default('localhost');
const existingHost = z.string().max(255).refine((v) => !/[\x00-\x1f\x7f]/.test(v), 'Geçersiz bağlantı adresi.').default('localhost');
const password = z
  .string()
  .min(8, 'Parola en az 8 karakter olmalı.')
  .max(128)
  .regex(/^[\x21-\x7e]+$/, 'Parola boşluk ve Türkçe karakter içermemeli (yazdırılabilir ASCII).');
const charset = z.enum(['utf8mb4', 'utf8mb3', 'latin1']);
const collation = z.string().regex(/^[a-z0-9_]{1,64}$/).optional();
const collationOk = (v: { charset?: string; collation?: string }) => !v.collation || !v.charset || v.collation.startsWith(`${v.charset}_`) || v.collation.startsWith('uca1400_');
const collationMsg = { message: 'Collation seçilen karakter setiyle uyumlu olmalı.', path: ['collation'] };

const createDbSchema = z
  .object({ engine, name: newDbName, charset: charset.default('utf8mb4'), collation, owner: existingName.optional(), user: z.object({ username: newUsername, host, password }).strict().optional() })
  .strict()
  .refine(collationOk, collationMsg);
const alterSchema = z
  .object({ engine, charset: charset.optional(), collation, owner: existingName.optional(), newName: newDbName.optional() })
  .strict()
  .refine((v) => v.charset || v.collation || v.owner || v.newName, 'Değişiklik yok.')
  .refine(collationOk, collationMsg);
const userSchema = z.object({ engine, username: newUsername, host, password }).strict();
const userRefSchema = z.object({ engine, username: existingName, host: existingHost }).strict();
const passwordSchema = z.object({ engine, username: existingName, host: existingHost, password }).strict();
const grantSchema = z.object({ engine, username: existingName, host: existingHost, database: existingName, level: z.enum(['ALL', 'READ']) }).strict();
const revokeSchema = z.object({ engine, username: existingName, host: existingHost, database: existingName }).strict();

@Controller('databases')
export class DatabasesController {
  constructor(
    private readonly dbs: DatabasesService,
    private readonly agent: AgentClient,
  ) {}

  /** Sunucuda kurulu veritabanı servisleri. */
  @Get('engines')
  async engines() {
    return { items: await this.dbs.engines() };
  }

  // ------------------------------------------------------------ kullanıcılar

  @Post('users')
  createUser(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { engine: e, ...u } = parseBody(userSchema, body);
    return this.dbs.createUser(e, u, { auth, ip });
  }

  @Post('users/delete')
  @RequireReauth()
  dropUser(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(userRefSchema, body);
    return this.dbs.dropUser(b.engine, b.username, b.host, { auth, ip });
  }

  @Post('users/password')
  @RequireReauth()
  @HttpCode(200)
  setPassword(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(passwordSchema, body);
    return this.dbs.setPassword(b.engine, b.username, b.host, b.password, { auth, ip });
  }

  @Post('grants')
  @RequireReauth()
  grant(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { engine: e, ...g } = parseBody(grantSchema, body);
    return this.dbs.grant(e, g, { auth, ip });
  }

  @Post('grants/revoke')
  @RequireReauth()
  revoke(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { engine: e, ...g } = parseBody(revokeSchema, body);
    return this.dbs.revoke(e, g, { auth, ip });
  }

  // ------------------------------------------------------------ veritabanları

  @Get()
  overview(@Query() query: unknown) {
    return this.dbs.overview(parseBody(engineQuery, query).engine);
  }

  @Post()
  create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return this.dbs.createDatabase(parseBody(createDbSchema, body), { auth, ip });
  }

  @Patch(':name')
  @RequireReauth()
  alter(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('name') name: string, @Body() body: unknown) {
    return this.dbs.alter({ name: parseBody(existingName, name), ...parseBody(alterSchema, body) }, { auth, ip });
  }

  @Delete(':name')
  @RequireReauth()
  drop(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('name') name: string, @Query() query: unknown) {
    return this.dbs.dropDatabase(parseBody(engineQuery, query).engine, parseBody(existingName, name), { auth, ip });
  }

  @Get(':name/export')
  async export(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('name') name: string, @Query() query: unknown, @Res() res: Response) {
    const n = parseBody(existingName, name);
    const e = parseBody(engineQuery, query).engine;
    const r = await this.dbs.run('database.export', n, { auth, ip }, () => this.agent.call('db.export', { engine: e, name: n }, { timeoutMs: 2 * 60 * 60_000 }), { engine: e });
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
  @RequireReauth()
  @UseInterceptors(FileInterceptor('file'))
  async import(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('name') name: string, @Query() query: unknown, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new AppError('VALIDATION_ERROR', 'SQL dosyası seçilmedi.');
    try {
      const n = parseBody(existingName, name);
      const e = parseBody(engineQuery, query).engine;
      if (!/\.sql(\.gz)?$/i.test(file.originalname)) throw new AppError('VALIDATION_ERROR', 'Yalnızca .sql ve .sql.gz dosyaları içe aktarılabilir.');
      return await this.dbs.run('database.import', n, { auth, ip }, () => this.agent.call('db.import', { engine: e, name: n, source: file.path }, { timeoutMs: 2 * 60 * 60_000 }), {
        engine: e,
        fileName: file.originalname.slice(0, 200),
        size: file.size,
      });
    } finally {
      await unlink(file.path).catch(() => undefined);
    }
  }
}
