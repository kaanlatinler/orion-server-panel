import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuditStatus } from '@prisma/client';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { ClientIp, CurrentAuth, Public, RequireReauth } from '../common/decorators';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { APP_CONFIG, AppConfig } from '../config/config';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
import { clearAuthCookies, setAuthCookies } from './cookies';
import { passwordPolicy } from './password.service';
import { SessionService } from './session.service';

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Kullanıcı adı gerekli.').max(64),
  password: z.string().min(1, 'Parola gerekli.').max(128),
});
const reauthSchema = z.object({ password: z.string().min(1, 'Parola gerekli.').max(128) });
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Mevcut parola gerekli.').max(128),
  newPassword: passwordPolicy,
});
const sessionIdSchema = z.string().regex(/^[a-z0-9]{20,40}$/, 'Geçersiz oturum kimliği.');

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { username, password } = parseBody(loginSchema, body);
    const { token, user } = await this.auth.login(username, password, req.ip ?? 'unknown', req.header('user-agent') ?? '');
    setAuthCookies(res, this.config, token, this.sessions.csrfTokenForRawToken(token));
    return { user };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Res({ passthrough: true }) res: Response) {
    await this.sessions.revoke(auth.sessionId);
    clearAuthCookies(res, this.config);
    await this.audit.record({ action: 'auth.logout', status: AuditStatus.SUCCESS, userId: auth.userId, username: auth.username, ip });
    return { ok: true };
  }

  @Get('me')
  async me(@CurrentAuth() auth: AuthContext) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId } });
    return {
      user: this.auth.toPublic(user),
      session: { id: auth.sessionId, reauthValid: this.sessions.isReauthValid(auth.reauthAt) },
      csrfToken: auth.csrfToken,
    };
  }

  /** Parola doğrulaması geçerliyse 200 döner; indirme ve yükleme öncesinde arayüz tarafından çağrılır. */
  @RequireReauth()
  @Get('reauth')
  reauthCheck() {
    return { ok: true };
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('reauth')
  @HttpCode(200)
  async reauth(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { password } = parseBody(reauthSchema, body);
    const at = await this.auth.reauthenticate(auth.userId, auth.sessionId, password, ip);
    return { reauthAt: at };
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password')
  @HttpCode(200)
  async changePassword(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { currentPassword, newPassword } = parseBody(changePasswordSchema, body);
    const revokedSessions = await this.auth.changePassword(auth.userId, auth.sessionId, currentPassword, newPassword, ip);
    return { ok: true, revokedSessions };
  }

  @Get('sessions')
  async listSessions(@CurrentAuth() auth: AuthContext) {
    const items = await this.sessions.listForUser(auth.userId);
    return { items: items.map((s) => ({ ...s, current: s.id === auth.sessionId })) };
  }

  @Delete('sessions/:id')
  async revokeSession(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Param('id') id: string) {
    const sessionId = parseBody(sessionIdSchema, id);
    if (sessionId === auth.sessionId) {
      throw new AppError('VALIDATION_ERROR', 'Mevcut oturumu sonlandırmak için çıkış yapın.');
    }
    const r = await this.prisma.session.deleteMany({ where: { id: sessionId, userId: auth.userId } });
    if (r.count === 0) throw new AppError('NOT_FOUND', 'Oturum bulunamadı.');
    await this.audit.record({ action: 'auth.session.revoke', status: AuditStatus.SUCCESS, userId: auth.userId, username: auth.username, ip, target: sessionId });
    return { ok: true };
  }
}
