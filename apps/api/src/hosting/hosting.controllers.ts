import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { DomainsService } from './domains.service';
import { ServerAddressService } from './server-address.service';
import { SiteKind, SitesService } from './sites.service';
import { SslService } from './ssl.service';
import { SubdomainsService } from './subdomains.service';

const idSchema = z.string().regex(/^c[a-z0-9]{20,32}$/, 'Geçersiz kimlik.');
const docRoot = z.string().trim().min(1).max(255);
const createDomainSchema = z.object({
  name: z.string().trim().min(1, 'Alan adı gerekli.').max(253),
  withWww: z.boolean().default(true),
  documentRoot: docRoot.optional(),
});
const updateDomainSchema = z
  .object({ documentRoot: docRoot.optional(), forceHttps: z.boolean().optional(), hsts: z.boolean().optional(), withWww: z.boolean().optional() })
  .strict();
const updateSubSchema = updateDomainSchema.omit({ withWww: true });
const createSubSchema = z
  .object({
    domainId: idSchema.optional(),
    /** Üst alan adı panel dışında kurulmuşsa adı (domainId yerine). */
    parent: z.string().trim().min(1).max(253).optional(),
    label: z.string().trim().min(1, 'Alt alan adı gerekli.').max(63),
    documentRoot: docRoot.optional(),
  })
  .refine((v) => !!v.domainId !== !!v.parent, { message: 'Üst alan adını seçin.', path: ['domainId'] });
const deleteSchema = z.object({ archiveFiles: z.boolean().default(true) }).default({});
const kindSchema = z.enum(['domain', 'subdomain']);
const autoRenewSchema = z.object({ autoRenew: z.boolean() });

@Controller('hosting')
export class HostingController {
  constructor(private readonly addresses: ServerAddressService) {}

  @Get('addresses')
  addressesInfo() {
    return this.addresses.get();
  }
}

@Controller('domains')
export class DomainsController {
  constructor(
    private readonly domains: DomainsService,
    private readonly sites: SitesService,
  ) {}

  @Get()
  async list() {
    return { items: await this.domains.list() };
  }

  @Post()
  create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    return this.domains.create(parseBody(createDomainSchema, body), { auth, ip });
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.domains.get(parseBody(idSchema, id));
  }

  @Patch(':id')
  update(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Body() body: unknown) {
    return this.domains.update(parseBody(idSchema, id), parseBody(updateDomainSchema, body), { auth, ip });
  }

  @Post(':id/enable')
  @HttpCode(200)
  async enable(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    await this.sites.setEnabled('domain', parseBody(idSchema, id), true, { auth, ip });
    return this.domains.get(id);
  }

  @Post(':id/disable')
  @HttpCode(200)
  async disable(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    await this.sites.setEnabled('domain', parseBody(idSchema, id), false, { auth, ip });
    return this.domains.get(id);
  }

  @Post(':id/reapply')
  @HttpCode(200)
  async reapply(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    await this.sites.reapply('domain', parseBody(idSchema, id), { auth, ip });
    return this.domains.get(id);
  }

  @Get(':id/dns')
  async dns(@Param('id') id: string) {
    return this.sites.dnsRecords(await this.sites.load('domain', parseBody(idSchema, id)));
  }

  @Post(':id/dns/check')
  @HttpCode(200)
  async dnsCheck(@Param('id') id: string) {
    return { results: await this.sites.checkDns(await this.sites.load('domain', parseBody(idSchema, id))) };
  }

  @RequireReauth()
  @Delete(':id')
  remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Body() body: unknown) {
    return this.domains.remove(parseBody(idSchema, id), parseBody(deleteSchema, body ?? {}).archiveFiles, { auth, ip });
  }
}

@Controller('subdomains')
export class SubdomainsController {
  constructor(
    private readonly subs: SubdomainsService,
    private readonly domains: DomainsService,
    private readonly sites: SitesService,
  ) {}

  @Get()
  async list(@Query('domainId') domainId?: string) {
    return { items: await this.subs.list(domainId ? parseBody(idSchema, domainId) : undefined) };
  }

  @Post()
  create(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { domainId, parent, ...rest } = parseBody(createSubSchema, body);
    return domainId ? this.subs.create({ domainId, ...rest }, { auth, ip }) : this.domains.createUnderExternal({ parent: parent!, ...rest }, { auth, ip });
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.subs.get(parseBody(idSchema, id));
  }

  @Patch(':id')
  async update(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Body() body: unknown) {
    await this.sites.update('subdomain', parseBody(idSchema, id), parseBody(updateSubSchema, body), { auth, ip });
    return this.subs.get(id);
  }

  @Post(':id/enable')
  @HttpCode(200)
  async enable(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    await this.sites.setEnabled('subdomain', parseBody(idSchema, id), true, { auth, ip });
    return this.subs.get(id);
  }

  @Post(':id/disable')
  @HttpCode(200)
  async disable(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    await this.sites.setEnabled('subdomain', parseBody(idSchema, id), false, { auth, ip });
    return this.subs.get(id);
  }

  @Post(':id/reapply')
  @HttpCode(200)
  async reapply(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    await this.sites.reapply('subdomain', parseBody(idSchema, id), { auth, ip });
    return this.subs.get(id);
  }

  @Get(':id/dns')
  async dns(@Param('id') id: string) {
    return this.sites.dnsRecords(await this.sites.load('subdomain', parseBody(idSchema, id)));
  }

  @Post(':id/dns/check')
  @HttpCode(200)
  async dnsCheck(@Param('id') id: string) {
    return { results: await this.sites.checkDns(await this.sites.load('subdomain', parseBody(idSchema, id))) };
  }

  @RequireReauth()
  @Delete(':id')
  remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string, @Body() body: unknown) {
    return this.subs.remove(parseBody(idSchema, id), parseBody(deleteSchema, body ?? {}).archiveFiles, { auth, ip });
  }
}

@Controller('ssl')
export class SslController {
  constructor(private readonly ssl: SslService) {}

  @Get()
  list() {
    return this.ssl.list();
  }

  @Post(':kind/:id/precheck')
  @HttpCode(200)
  precheck(@Param('kind') kind: string, @Param('id') id: string) {
    return this.ssl.precheck(parseBody(kindSchema, kind) as SiteKind, parseBody(idSchema, id));
  }

  @Post(':kind/:id/issue')
  @HttpCode(200)
  issue(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string) {
    return this.ssl.issue(parseBody(kindSchema, kind) as SiteKind, parseBody(idSchema, id), { auth, ip });
  }

  @Post(':kind/:id/renew')
  @HttpCode(200)
  renew(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string) {
    return this.ssl.renew(parseBody(kindSchema, kind) as SiteKind, parseBody(idSchema, id), { auth, ip });
  }

  @Put(':kind/:id/auto-renew')
  autoRenew(@Param('kind') kind: string, @Param('id') id: string, @Body() body: unknown) {
    return this.ssl.setAutoRenew(parseBody(kindSchema, kind) as SiteKind, parseBody(idSchema, id), parseBody(autoRenewSchema, body).autoRenew);
  }

  @RequireReauth()
  @Delete(':kind/:id')
  remove(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('kind') kind: string, @Param('id') id: string) {
    return this.ssl.remove(parseBody(kindSchema, kind) as SiteKind, parseBody(idSchema, id), { auth, ip });
  }
}
