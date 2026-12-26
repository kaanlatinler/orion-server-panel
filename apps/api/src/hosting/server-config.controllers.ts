import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import { AuditService } from '../audit/audit.service';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import { absPath } from '../common/paths';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { ExternalSitesService } from './external-sites.service';

const TIMEOUT = { timeoutMs: 60_000 };
const SSL_TIMEOUT = { timeoutMs: 300_000 };

/** Panelin bulduğu ad: normal alan adı, joker (*.ornek.com) veya "_" olabilir. Asıl eşleme agent'ta yapılır. */
const hostSchema = z.string().min(1).max(253).regex(/^[a-z0-9_*.-]+$/i, 'Geçersiz alan adı.');
const aliasSchema = z.string().trim().toLowerCase().regex(/^(\*\.)?[a-z0-9]([a-z0-9.-]{0,250}[a-z0-9])?$/, 'Geçersiz ek alan adı.');
const updateSchema = z
  .object({ root: absPath.optional(), aliases: z.array(aliasSchema).max(50).optional() })
  .strict()
  .refine((v) => v.root !== undefined || v.aliases !== undefined, 'Değişiklik yok.');
const issueSchema = z.object({ forceHttps: z.boolean().default(true) }).strict();
const certName = z.string().min(1).max(253).regex(/^[A-Za-z0-9._*-]+$/, 'Geçersiz sertifika adı.');
const attachSchema = z.object({ name: certName, forceHttps: z.boolean().default(true) }).strict();
const content = z.string().max(2 * 1024 * 1024, 'Dosya en fazla 2 MB olabilir.');
const sha = z.string().regex(/^[a-f0-9]{64}$/, 'Geçersiz dosya özeti.');
const writeSchema = z.object({ path: absPath, content, sha256: sha }).strict();
const confName = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/, 'Geçersiz dosya adı.');
const createSchema = z.object({ name: confName, content, enable: z.boolean().default(true) }).strict();
const enableSchema = z.object({ path: absPath, enabled: z.boolean() }).strict();
const pathSchema = z.object({ path: absPath }).strict();
const snapshotId = z.string().regex(/^[A-Za-z0-9-]{10,64}$/, 'Geçersiz kimlik.');
const renewSchema = z.object({ name: certName, force: z.boolean().default(false) }).strict();
const nameSchema = z.object({ name: certName }).strict();

/** Panel dışında kurulmuş siteler: görüntüleme, düzenleme, SSL ve tanımı kaldırma. */
@Controller('hosting/external-sites')
export class ExternalSitesController {
  constructor(private readonly external: ExternalSitesService) {}

  @Get()
  async list() {
    return { items: await this.external.list() };
  }

  @RequireReauth()
  @Patch(':hostname')
  update(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('hostname') host: string, @Body() body: unknown) {
    return this.external.update(parseBody(hostSchema, host), parseBody(updateSchema, body), { auth, ip });
  }

  @RequireReauth()
  @Delete(':hostname')
  remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('hostname') host: string) {
    return this.external.remove(parseBody(hostSchema, host), { auth, ip });
  }

  @Post(':hostname/ssl/precheck')
  @HttpCode(200)
  precheck(@Param('hostname') host: string) {
    return this.external.precheck(parseBody(hostSchema, host));
  }

  @RequireReauth()
  @Post(':hostname/ssl/issue')
  @HttpCode(200)
  issue(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('hostname') host: string, @Body() body: unknown) {
    return this.external.issue(parseBody(hostSchema, host), parseBody(issueSchema, body ?? {}).forceHttps, { auth, ip });
  }

  @RequireReauth()
  @Post(':hostname/ssl/attach')
  @HttpCode(200)
  attach(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('hostname') host: string, @Body() body: unknown) {
    const b = parseBody(attachSchema, body);
    return this.external.attach(parseBody(hostSchema, host), b.name, b.forceHttps, { auth, ip });
  }
}

/** Nginx yapılandırma dosyaları ve yapılandırma geçmişi. Yazmalar agent'ta yedeklenir, test edilir, gerekirse geri alınır. */
@Controller('server-config')
export class ServerConfigController {
  constructor(
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
  ) {}

  @Get('nginx')
  async files() {
    return { items: await this.agent.call('nginx.files', {}, TIMEOUT) };
  }

  @Get('nginx/file')
  read(@Query('path') path?: string) {
    return this.agent.call('nginx.read', { path: parseBody(absPath, path) });
  }

  @RequireReauth()
  @Put('nginx/file')
  write(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(writeSchema, body);
    return this.audit.run('nginx.write', b.path, { auth, ip }, () => this.agent.call('nginx.write', b, TIMEOUT), { bytes: Buffer.byteLength(b.content) });
  }

  @RequireReauth()
  @Post('nginx')
  create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(createSchema, body);
    return this.audit.run('nginx.create', b.name, { auth, ip }, () => this.agent.call('nginx.create', b, TIMEOUT), { enable: b.enable });
  }

  @RequireReauth()
  @Post('nginx/enable')
  @HttpCode(200)
  enable(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(enableSchema, body);
    return this.audit.run(b.enabled ? 'nginx.enable' : 'nginx.disable', b.path, { auth, ip }, () => this.agent.call('nginx.enable', b, TIMEOUT));
  }

  @RequireReauth()
  @Post('nginx/delete')
  @HttpCode(200)
  remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(pathSchema, body);
    return this.audit.run('nginx.delete', b.path, { auth, ip }, () => this.agent.call('nginx.remove', b, TIMEOUT));
  }

  @Get('snapshots')
  async snapshots(@Query('path') path?: string) {
    return { items: await this.agent.call('config.snapshots', { path: path ? parseBody(absPath, path) : '', limit: 200 }) };
  }

  @RequireReauth()
  @Get('snapshots/:id')
  snapshot(@Param('id') id: string) {
    return this.agent.call('config.snapshot.read', { id: parseBody(snapshotId, id) });
  }

  @RequireReauth()
  @Post('snapshots/:id/restore')
  @HttpCode(200)
  restore(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    const sid = parseBody(snapshotId, id);
    return this.audit.run('config.restore', sid, { auth, ip }, () => this.agent.call('config.snapshot.restore', { id: sid }, TIMEOUT));
  }
}

/** Sunucudaki tüm sertifikalar (Certbot ve elle yüklenmiş olanlar). */
@Controller('certificates')
export class CertificatesController {
  constructor(
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list() {
    return { items: await this.agent.call('cert.list', {}, TIMEOUT) };
  }

  @RequireReauth()
  @Post('renew')
  @HttpCode(200)
  renew(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(renewSchema, body);
    return this.audit.run('certificate.renew', b.name, { auth, ip }, () => this.agent.call('cert.renew', b, SSL_TIMEOUT));
  }

  @RequireReauth()
  @Post('delete')
  @HttpCode(200)
  remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const b = parseBody(nameSchema, body);
    return this.audit.run('certificate.delete', b.name, { auth, ip }, () => this.agent.call('cert.delete', b, SSL_TIMEOUT));
  }
}
