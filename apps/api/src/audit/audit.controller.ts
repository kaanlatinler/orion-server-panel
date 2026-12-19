import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { parseBody } from '../common/zod';
import { AuditService } from './audit.service';

const querySchema = z.object({
  cursor: z.string().regex(/^\d+$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().max(96).regex(/^[a-z0-9._-]*$/).optional(),
});

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(@Query() query: unknown) {
    const q = parseBody(querySchema, query);
    return this.audit.list({ cursor: q.cursor ? BigInt(q.cursor) : undefined, limit: q.limit, action: q.action || undefined });
  }
}
