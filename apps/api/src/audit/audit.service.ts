import { Injectable, Logger } from '@nestjs/common';
import { AuditStatus, Prisma } from '@prisma/client';
import type { Actor } from '../common/types';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditEntry {
  action: string;
  status: AuditStatus;
  userId?: string | null;
  username?: string | null;
  ip?: string | null;
  target?: string | null;
  message?: string | null;
  metadata?: Prisma.InputJsonValue;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Audit kaydı yazar. Audit hatası asıl işlemi bozmaz ama loglanır. */
  async record(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          action: entry.action,
          status: entry.status,
          userId: entry.userId ?? null,
          username: entry.username ?? null,
          ip: entry.ip ?? null,
          target: entry.target?.slice(0, 255) ?? null,
          message: entry.message?.slice(0, 1024) ?? null,
          metadata: entry.metadata,
        },
      });
    } catch (err) {
      this.logger.error(`Audit kaydı yazılamadı: ${entry.action}`, (err as Error).stack);
    }
  }

  /** İşlemi yürütür; sonucu (başarı veya hata) audit günlüğüne yazar. */
  async run<T>(action: string, target: string, actor: Actor, fn: () => Promise<T>, metadata?: Record<string, unknown>): Promise<T> {
    const base = { action, target, userId: actor.auth.userId, username: actor.auth.username, ip: actor.ip, metadata: metadata as Prisma.InputJsonValue };
    try {
      const r = await fn();
      await this.record({ ...base, status: AuditStatus.SUCCESS });
      return r;
    } catch (err) {
      await this.record({ ...base, status: AuditStatus.FAILURE, message: (err as Error).message });
      throw err;
    }
  }

  async list(params: { cursor?: bigint; limit: number; action?: string; status?: AuditStatus; since?: Date; until?: Date; q?: string }) {
    const where: Prisma.AuditLogWhereInput = {};
    if (params.action) where.action = { startsWith: params.action };
    if (params.status) where.status = params.status;
    if (params.since || params.until) where.createdAt = { gte: params.since, lte: params.until };
    if (params.q) {
      where.OR = [{ target: { contains: params.q } }, { username: { contains: params.q } }, { ip: { contains: params.q } }, { message: { contains: params.q } }];
    }
    const rows = await this.prisma.auditLog.findMany({
      where,
      orderBy: { id: 'desc' },
      take: params.limit + 1,
      ...(params.cursor ? { cursor: { id: params.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > params.limit;
    const items = rows.slice(0, params.limit).map((r) => ({ ...r, id: r.id.toString() }));
    return { items, nextCursor: hasMore ? items[items.length - 1]?.id ?? null : null };
  }
}
