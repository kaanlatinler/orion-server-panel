import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from '../common/app-error';
import { IS_PUBLIC, REQUIRES_REAUTH, SKIP_CSRF } from '../common/decorators';
import { CryptoService } from '../crypto/crypto.service';
import { isIpAllowed } from '../settings/ip-allowlist';
import { SettingsService } from '../settings/settings.service';
import { CSRF_HEADER, SESSION_COOKIE, SessionService } from './session.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Tarayıcı istemcisinin her istekte gönderdiği başlık; çapraz siteden basit form gönderimini engeller. */
export const CLIENT_HEADER = 'x-orion-client';

/** Ayarlardaki IP allowlist'e göre erişimi kısıtlar (liste boşsa serbest). */
@Injectable()
export class IpAllowlistGuard implements CanActivate {
  constructor(private readonly settings: SettingsService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const allowlist = await this.settings.get('security.ipAllowlist');
    if (!isIpAllowed(allowlist, req.ip ?? '')) {
      throw new AppError('IP_NOT_ALLOWED', 'Bu IP adresinden panele erişim izni yok.');
    }
    return true;
  }
}

/**
 * Oturum, CSRF ve yeniden doğrulama denetimi.
 * - @Public() olmayan her uç nokta geçerli oturum ister.
 * - Durum değiştiren her istek X-Orion-Client başlığı ister; oturum varsa X-CSRF-Token doğrulanır.
 * - @RequireReauth() uç noktaları son birkaç dakikada parola doğrulaması ister.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly crypto: CryptoService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const targets = [ctx.getHandler(), ctx.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets) ?? false;
    const skipCsrf = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF, targets) ?? false;
    const mutating = !SAFE_METHODS.has(req.method);

    if (mutating && !skipCsrf && req.header(CLIENT_HEADER) !== 'web') {
      throw new AppError('CSRF_INVALID', 'İstek doğrulanamadı (istemci başlığı eksik).');
    }

    const token: unknown = req.cookies?.[SESSION_COOKIE];
    const session = typeof token === 'string' ? await this.sessions.validate(token) : null;
    if (session) {
      req.auth = {
        sessionId: session.id,
        userId: session.userId,
        username: session.user.username,
        reauthAt: session.reauthAt,
        csrfToken: this.sessions.csrfTokenFor(session.tokenHash),
      };
    }

    if (isPublic) return true;
    if (!req.auth) throw new AppError('UNAUTHORIZED', 'Oturum açmanız gerekiyor.');

    if (mutating && !skipCsrf) {
      const header = req.header(CSRF_HEADER) ?? '';
      if (!this.crypto.safeEqual(header, req.auth.csrfToken)) {
        throw new AppError('CSRF_INVALID', 'Güvenlik doğrulaması başarısız. Sayfayı yenileyip tekrar deneyin.');
      }
    }

    const requiresReauth = this.reflector.getAllAndOverride<boolean>(REQUIRES_REAUTH, targets) ?? false;
    if (requiresReauth && !this.sessions.isReauthValid(req.auth.reauthAt)) {
      throw new AppError('REAUTH_REQUIRED', 'Bu işlem için parolanızı yeniden doğrulamanız gerekiyor.');
    }
    return true;
  }
}

