import { Controller, Get, Query } from '@nestjs/common';
import { AuditStatus } from '@prisma/client';
import { z } from 'zod';
import { parseBody } from '../common/zod';
import { dropEmpty } from '../logs/log-query';
import { AuditService } from './audit.service';

const querySchema = z.object({
  cursor: z.string().regex(/^\d+$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().max(96).regex(/^[a-z0-9._-]*$/).optional(),
  status: z.enum(['SUCCESS', 'FAILURE']).optional(),
  since: z.string().datetime({ offset: true }).optional(),
  until: z.string().datetime({ offset: true }).optional(),
  q: z.string().trim().max(100).optional(),
});

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(@Query() query: unknown) {
    const q = parseBody(querySchema, dropEmpty(query));
    return this.audit.list({
      cursor: q.cursor ? BigInt(q.cursor) : undefined,
      limit: q.limit,
      action: q.action || undefined,
      status: q.status ? AuditStatus[q.status] : undefined,
      since: q.since ? new Date(q.since) : undefined,
      until: q.until ? new Date(q.until) : undefined,
      q: q.q || undefined,
    });
  }
}
