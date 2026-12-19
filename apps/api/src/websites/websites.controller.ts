import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SourceType, WebsiteType } from '@prisma/client';
import { unlink } from 'node:fs/promises';
import { posix } from 'node:path';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import { AppError } from '../common/app-error';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { SitesService } from '../hosting/sites.service';
import { DeploymentsService } from './deployments.service';
import { envSchema } from './env';
import { normalizeAppDir, WebsitesService } from './websites.service';

const idSchema = z.string().regex(/^c[a-z0-9]{20,32}$/, 'Geçersiz kimlik.');
const runtimeId = z.string().regex(/^(node:(system|\d{2})|python:3\.\d{1,2})$/, 'Geçersiz çalışma ortamı.');
const phpVersion = z.string().regex(/^\d\.\d$/, 'Geçersiz PHP sürümü.');
const phpSettings = z
  .object({
    memoryLimitMb: z.number().int().min(32).max(8192),
    uploadMaxMb: z.number().int().min(1).max(4096),
    maxExecutionTime: z.number().int().min(5).max(3600),
    maxChildren: z.number().int().min(1).max(100),
    displayErrors: z.boolean(),
  })
  .partial()
  .strict();
const gitSchema = z
  .object({
    url: z.string().trim().min(1, 'Depo adresi gerekli.').max(512),
    branch: z.string().trim().min(1, 'Dal adı gerekli.').max(200),
    username: z.string().trim().max(64).nullable().optional(),
    token: z.string().max(512).nullable().optional(),
  })
  .strict();
const relPath = z.string().trim().min(1).max(255);

const createSchema = z
  .object({
    siteKind: z.enum(['domain', 'subdomain']),
    siteId: idSchema,
    type: z.nativeEnum(WebsiteType),
    source: z.nativeEnum(SourceType).default(SourceType.UPLOAD),
    appDir: relPath.optional(),
    documentRoot: relPath.optional(),
    spa: z.boolean().optional(),
    phpVersion: phpVersion.optional(),
    phpSettings: phpSettings.optional(),
    laravel: z.boolean().optional(),
    nodeRuntime: runtimeId.nullable().optional(),
    runtimeId: runtimeId.optional(),
    startCommand: z.string().max(1024).optional(),
    installDeps: z.boolean().optional(),
    buildCommands: z.string().max(10_000).optional(),
    env: envSchema.optional(),
    git: gitSchema.optional(),
  })
  .strict();

const updateSchema = z
  .object({
    appDir: relPath.optional(),
    documentRoot: relPath.optional(),
    spa: z.boolean().optional(),
    phpVersion: phpVersion.optional(),
    phpSettings: phpSettings.optional(),
    laravel: z.boolean().optional(),
    nodeRuntime: runtimeId.nullable().optional(),
    runtimeId: runtimeId.optional(),
    startCommand: z.string().max(1024).optional(),
    installDeps: z.boolean().optional(),
    buildCommands: z.string().max(10_000).optional(),
    git: gitSchema.nullable().optional(),
  })
  .strict();

const uploadQuery = z.object({
  path: relPath.optional(),
  extract: z.enum(['0', '1']).default('1'),
  stripTop: z.enum(['0', '1']).default('1'),
});

@Controller('websites')
export class WebsitesController {
  constructor(
    private readonly websites: WebsitesService,
    private readonly deployments: DeploymentsService,
    private readonly agent: AgentClient,
    private readonly sites: SitesService,
  ) {}

  @Get()
  async list() {
    return { items: await this.websites.list() };
  }

  @Get('candidates')
  async candidates() {
    return { items: await this.websites.candidates() };
  }

  @Post()
  async create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const input = parseBody(createSchema, body);
    const id = await this.websites.create(input, { auth, ip });
    if (input.source === SourceType.GIT) {
      await this.deployments.start(id, 'initial', { auth, ip }).catch(() => undefined);
    }
    return this.websites.get(id);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.websites.get(parseBody(idSchema, id));
  }

  @Patch(':id')
  update(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Body() body: unknown) {
    return this.websites.update(parseBody(idSchema, id), parseBody(updateSchema, body), { auth, ip });
  }

  @Delete(':id')
  @RequireReauth()
  remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    return this.websites.remove(parseBody(idSchema, id), { auth, ip });
  }

  @Get(':id/env')
  getEnv(@Param('id') id: string) {
    return this.websites.getEnv(parseBody(idSchema, id));
  }

  @Put(':id/env')
  setEnv(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Body() body: unknown) {
    const { env } = parseBody(z.object({ env: envSchema }).strict(), body);
    return this.websites.setEnv(parseBody(idSchema, id), env, { auth, ip });
  }

  // ------------------------------------------------------------ dağıtım

  @Get(':id/deployments')
  async deploymentsList(@Param('id') id: string) {
    return { items: await this.deployments.list(parseBody(idSchema, id)) };
  }

  @Get(':id/deployments/:depId')
  deployment(@Param('id') id: string, @Param('depId') depId: string) {
    return this.deployments.get(parseBody(idSchema, id), parseBody(idSchema, depId));
  }

  @Post(':id/deploy')
  deploy(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    return this.deployments.start(parseBody(idSchema, id), 'manual', { auth, ip });
  }

  @Post(':id/deployments/:depId/cancel')
  cancel(@Param('id') id: string, @Param('depId') depId: string) {
    return this.deployments.cancel(parseBody(idSchema, id), parseBody(idSchema, depId));
  }

  // ------------------------------------------------------------ uygulama

  @Get(':id/app')
  appStatus(@Param('id') id: string) {
    return this.websites.appStatus(parseBody(idSchema, id));
  }

  @Post(':id/app/:action')
  appAction(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Param('action') action: string) {
    const a = parseBody(z.enum(['start', 'stop', 'restart']), action);
    return this.websites.appAction(parseBody(idSchema, id), a, { auth, ip });
  }

  @Get(':id/app/logs')
  appLogs(@Param('id') id: string, @Query('lines') lines?: string) {
    const n = parseBody(z.coerce.number().int().min(10).max(5000).default(300), lines);
    return this.websites.appLogs(parseBody(idSchema, id), n);
  }

  // ------------------------------------------------------------ dosya yükleme

  @Post(':id/upload')
  @UseInterceptors(FileInterceptor('file'))
  async upload(
    @CurrentAuth() auth: AuthContext,
    @ClientIp() ip: string,
    @Param('id') id: string,
    @Query() query: unknown,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!file) throw new AppError('VALIDATION_ERROR', 'Dosya seçilmedi.');
    try {
      const q = parseBody(uploadQuery, query);
      const w = await this.websites.loadFull(parseBody(idSchema, id));
      const site = await this.websites.siteOf(w);
      const rel = q.path ? normalizeAppDir(q.path) : w.appDir;
      const original = Buffer.from(file.originalname, 'latin1').toString('utf8');
      const fileName = posix.basename(original.replace(/\\/g, '/'));
      if (!fileName || fileName === '.' || fileName === '..' || /[\x00-\x1f\x7f]/.test(fileName)) throw new AppError('VALIDATION_ERROR', 'Geçersiz dosya adı.');
      const isZip = q.extract === '1' && /\.zip$/i.test(fileName);
      const result = await this.sites.run(site, isZip ? 'website.upload.zip' : 'website.upload.file', { auth, ip }, () =>
        this.agent.call(
          'site.upload',
          {
            name: site.hostname,
            rootPath: site.rootPath,
            dest: posix.join(site.rootPath, rel),
            source: file.path,
            kind: isZip ? 'zip' : 'file',
            fileName: isZip ? undefined : fileName,
            stripTop: q.stripTop === '1',
          },
          { timeoutMs: 30 * 60_000 },
        ),
      { fileName, dest: rel, size: file.size });
      return { ...result, extracted: isZip, dest: rel };
    } finally {
      // Agent dosyayı işledikten sonra siler; hata durumunda burada temizlenir.
      await unlink(file.path).catch(() => undefined);
    }
  }
}

@Controller()
export class RuntimesController {
  constructor(
    private readonly agent: AgentClient,
    private readonly websites: WebsitesService,
  ) {}

  @Get('runtimes')
  async runtimes() {
    const [php, runtimes] = await Promise.all([this.agent.call('php.versions', {}), this.agent.call('runtime.list', {})]);
    return { php, runtimes };
  }

  @Post('runtimes/node')
  installNode(@Body() body: unknown) {
    const { major } = parseBody(z.object({ major: z.number().int().min(18).max(40) }).strict(), body);
    return this.agent.call('runtime.node.install', { major });
  }

  @Get('runtimes/jobs/:jobId')
  job(@Param('jobId') jobId: string, @Query('offset') offset?: string) {
    const id = parseBody(z.string().regex(/^[a-f0-9]{24}$/, 'Geçersiz iş kimliği.'), jobId);
    const off = parseBody(z.coerce.number().int().min(0).default(0), offset);
    return this.agent.call('job.status', { id, offset: off });
  }

  @Get('applications')
  async applications() {
    return { items: await this.websites.applications() };
  }
}
