import { Inject, Injectable } from '@nestjs/common';
import type { Session, User } from '@prisma/client';
import { APP_CONFIG, AppConfig } from '../config/config';
import { CryptoService } from '../crypto/crypto.service';
import { PrismaService } from '../prisma/prisma.service';

export const SESSION_COOKIE = 'orion_session';
export const CSRF_COOKIE = 'orion_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/** lastSeenAt en fazla bu sıklıkta güncellenir (gereksiz DB yazımını önler). */
const TOUCH_INTERVAL_MS = 60_000;

export type SessionWithUser = Session & { user: User };

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(userId: string, ip: string, userAgent: string): Promise<{ token: string; session: Session }> {
    const token = this.crypto.randomToken(32);
    const now = Date.now();
    const session = await this.prisma.session.create({
      data: {
        tokenHash: this.crypto.sha256(token),
        userId,
        ip: ip.slice(0, 64),
        userAgent: userAgent.slice(0, 512),
        expiresAt: new Date(now + this.config.session.absoluteMs),
        // Girişte parola yeni doğrulandığı için yeniden doğrulama penceresi açılır.
        reauthAt: new Date(now),
      },
    });
    return { token, session };
  }

  /** Token'ı doğrular; süresi dolmuş veya boşta kalmış oturumları siler. */
  async validate(token: string): Promise<SessionWithUser | null> {
    if (!token || token.length > 128) return null;
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: this.crypto.sha256(token) },
      include: { user: true },
    });
    if (!session) return null;

    const now = Date.now();
    const idleExpired = now - session.lastSeenAt.getTime() > this.config.session.idleMs;
    if (session.expiresAt.getTime() <= now || idleExpired) {
      await this.prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
      return null;
    }

    if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.prisma.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } });
    }
    return session;
  }

  csrfTokenFor(sessionTokenHash: string): string {
    return this.crypto.hmac('csrf', sessionTokenHash);
  }

  csrfTokenForRawToken(token: string): string {
    return this.csrfTokenFor(this.crypto.sha256(token));
  }

  isReauthValid(reauthAt: Date | null): boolean {
    return !!reauthAt && Date.now() - reauthAt.getTime() <= this.config.session.reauthWindowMs;
  }

  async markReauth(sessionId: string): Promise<Date> {
    const now = new Date();
    await this.prisma.session.update({ where: { id: sessionId }, data: { reauthAt: now } });
    return now;
  }

  async revoke(sessionId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { id: sessionId } });
  }

  async revokeOthers(userId: string, keepSessionId: string): Promise<number> {
    const r = await this.prisma.session.deleteMany({ where: { userId, NOT: { id: keepSessionId } } });
    return r.count;
  }

  listForUser(userId: string) {
    return this.prisma.session.findMany({
      where: { userId, expiresAt: { gt: new Date() } },
      orderBy: { lastSeenAt: 'desc' },
      select: { id: true, ip: true, userAgent: true, createdAt: true, lastSeenAt: true, expiresAt: true },
    });
  }

  async purgeExpired(): Promise<number> {
    const idleCutoff = new Date(Date.now() - this.config.session.idleMs);
    const r = await this.prisma.session.deleteMany({
      where: { OR: [{ expiresAt: { lte: new Date() } }, { lastSeenAt: { lt: idleCutoff } }] },
    });
    return r.count;
  }
}
