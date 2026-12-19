import { Injectable } from '@nestjs/common';
import { AuditStatus } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { PrismaService } from '../prisma/prisma.service';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';

export const MAX_FAILED_LOGINS = 5;
export const LOCK_DURATION_MS = 15 * 60_000;

export interface PublicUser {
  id: string;
  username: string;
  email: string | null;
  displayName: string | null;
  lastLoginAt: Date | null;
  lastLoginIp: string | null;
  passwordChangedAt: Date;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  toPublic(u: PublicUser): PublicUser {
    return {
      id: u.id,
      username: u.username,
      email: u.email,
      displayName: u.displayName,
      lastLoginAt: u.lastLoginAt,
      lastLoginIp: u.lastLoginIp,
      passwordChangedAt: u.passwordChangedAt,
    };
  }

  async login(username: string, password: string, ip: string, userAgent: string) {
    const user = await this.prisma.user.findUnique({ where: { username } });
    if (!user) {
      await this.passwords.burnTime(password);
      await this.audit.record({ action: 'auth.login', status: AuditStatus.FAILURE, username, ip, message: 'Bilinmeyen kullanıcı' });
      throw new AppError('INVALID_CREDENTIALS', 'Kullanıcı adı veya parola hatalı.');
    }

    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      await this.audit.record({ action: 'auth.login', status: AuditStatus.FAILURE, userId: user.id, username, ip, message: 'Hesap kilitli' });
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
      throw new AppError('ACCOUNT_LOCKED', `Çok fazla başarısız deneme. Hesap ${minutes} dakika kilitli.`);
    }

    const ok = await this.passwords.verify(user.passwordHash, password);
    if (!ok) {
      const failed = user.failedLoginCount + 1;
      const lock = failed >= MAX_FAILED_LOGINS;
      await this.prisma.user.update({
        where: { id: user.id },
        data: lock
          ? { failedLoginCount: 0, lockedUntil: new Date(Date.now() + LOCK_DURATION_MS) }
          : { failedLoginCount: failed },
      });
      await this.audit.record({
        action: 'auth.login',
        status: AuditStatus.FAILURE,
        userId: user.id,
        username,
        ip,
        message: lock ? 'Hatalı parola, hesap kilitlendi' : 'Hatalı parola',
      });
      throw new AppError('INVALID_CREDENTIALS', 'Kullanıcı adı veya parola hatalı.');
    }

    const rehash = this.passwords.needsRehash(user.passwordHash) ? await this.passwords.hash(password) : undefined;
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginCount: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
        lastLoginIp: ip,
        ...(rehash ? { passwordHash: rehash } : {}),
      },
    });
    const { token, session } = await this.sessions.create(user.id, ip, userAgent);
    await this.audit.record({ action: 'auth.login', status: AuditStatus.SUCCESS, userId: user.id, username, ip });
    return { token, session, user: this.toPublic(updated) };
  }

  async reauthenticate(userId: string, sessionId: string, password: string, ip: string): Promise<Date> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await this.passwords.verify(user.passwordHash, password))) {
      await this.audit.record({ action: 'auth.reauth', status: AuditStatus.FAILURE, userId, username: user.username, ip });
      throw new AppError('INVALID_CREDENTIALS', 'Parola hatalı.');
    }
    const at = await this.sessions.markReauth(sessionId);
    await this.audit.record({ action: 'auth.reauth', status: AuditStatus.SUCCESS, userId, username: user.username, ip });
    return at;
  }

  async changePassword(userId: string, sessionId: string, current: string, next: string, ip: string): Promise<number> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await this.passwords.verify(user.passwordHash, current))) {
      await this.audit.record({ action: 'auth.password.change', status: AuditStatus.FAILURE, userId, username: user.username, ip, message: 'Mevcut parola hatalı' });
      throw new AppError('INVALID_CREDENTIALS', 'Mevcut parola hatalı.');
    }
    if (current === next) {
      throw new AppError('VALIDATION_ERROR', 'Yeni parola mevcut paroladan farklı olmalı.');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await this.passwords.hash(next), passwordChangedAt: new Date() },
    });
    const revoked = await this.sessions.revokeOthers(userId, sessionId);
    await this.audit.record({
      action: 'auth.password.change',
      status: AuditStatus.SUCCESS,
      userId,
      username: user.username,
      ip,
      message: `${revoked} diğer oturum sonlandırıldı`,
    });
    return revoked;
  }
}
