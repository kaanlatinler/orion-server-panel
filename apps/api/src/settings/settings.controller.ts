import { Body, Controller, Get, Put } from '@nestjs/common';
import { AuditStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import type { AuthContext } from '../common/types';
import { isIpAllowed } from './ip-allowlist';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async all(@ClientIp() ip: string) {
    return {
      general: await this.settings.get('panel.general'),
      ssl: await this.settings.get('ssl.general'),
      backup: await this.settings.get('backup.general'),
      security: { ipAllowlist: await this.settings.get('security.ipAllowlist'), currentIp: ip },
    };
  }

  @Put('general')
  async updateGeneral(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const value = await this.settings.set('panel.general', body);
    await this.audit.record({ action: 'settings.general.update', status: AuditStatus.SUCCESS, userId: auth.userId, username: auth.username, ip });
    return value;
  }

  @Put('ssl')
  async updateSsl(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const value = await this.settings.set('ssl.general', body);
    await this.audit.record({ action: 'settings.ssl.update', status: AuditStatus.SUCCESS, userId: auth.userId, username: auth.username, ip });
    return value;
  }

  @Put('backup')
  async updateBackup(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const value = await this.settings.set('backup.general', body);
    await this.audit.record({ action: 'settings.backup.update', status: AuditStatus.SUCCESS, userId: auth.userId, username: auth.username, ip, metadata: value });
    return value;
  }

  @RequireReauth()
  @Put('security/ip-allowlist')
  async updateIpAllowlist(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const entries = (body as { entries?: unknown } | null)?.entries;
    const list = Array.isArray(entries) ? entries.map((e) => (typeof e === 'string' ? e.trim() : e)).filter((e) => e !== '') : entries;
    // Kendini kilitleme koruması: yeni liste mevcut IP'yi kapsamalı.
    if (Array.isArray(list) && list.length > 0 && list.every((e) => typeof e === 'string')) {
      if (!isIpAllowed(list as string[], ip)) {
        throw new AppError('VALIDATION_ERROR', `Bu liste mevcut IP adresinizi (${ip}) içermiyor; kaydedilirse panele erişiminizi kaybedersiniz.`);
      }
    }
    const value = await this.settings.set('security.ipAllowlist', list);
    await this.audit.record({
      action: 'settings.security.ip-allowlist',
      status: AuditStatus.SUCCESS,
      userId: auth.userId,
      username: auth.username,
      ip,
      metadata: { entries: value },
    });
    return { ipAllowlist: value };
  }
}
