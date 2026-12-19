import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthContext } from './types';

export const IS_PUBLIC = 'orion:isPublic';
/** Oturum gerektirmeyen uç nokta (ör. giriş). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const REQUIRES_REAUTH = 'orion:requiresReauth';
/** Son birkaç dakika içinde parola ile yeniden doğrulama gerektiren kritik işlem. */
export const RequireReauth = () => SetMetadata(REQUIRES_REAUTH, true);

export const SKIP_CSRF = 'orion:skipCsrf';
export const SkipCsrf = () => SetMetadata(SKIP_CSRF, true);

export const CurrentAuth = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<Request>();
  if (!req.auth) throw new Error('CurrentAuth: oturum yok');
  return req.auth;
});

export const ClientIp = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest<Request>();
  return req.ip ?? 'unknown';
});
