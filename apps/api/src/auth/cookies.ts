import type { CookieOptions, Response } from 'express';
import type { AppConfig } from '../config/config';
import { CSRF_COOKIE, SESSION_COOKIE } from './session.service';

function base(config: AppConfig): CookieOptions {
  return { secure: config.cookieSecure, sameSite: 'strict', path: '/' };
}

export function setAuthCookies(res: Response, config: AppConfig, token: string, csrf: string): void {
  const maxAge = config.session.absoluteMs;
  res.cookie(SESSION_COOKIE, token, { ...base(config), httpOnly: true, maxAge });
  // CSRF çerezi JS tarafından okunur ve X-CSRF-Token başlığında geri gönderilir.
  res.cookie(CSRF_COOKIE, csrf, { ...base(config), httpOnly: false, maxAge });
}

export function clearAuthCookies(res: Response, config: AppConfig): void {
  res.clearCookie(SESSION_COOKIE, { ...base(config), httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...base(config), httpOnly: false });
}
