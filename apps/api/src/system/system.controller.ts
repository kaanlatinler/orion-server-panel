import { Body, Controller, Get, HttpCode, MessageEvent, Post, Query, Sse } from '@nestjs/common';
import { AuditStatus } from '@prisma/client';
import { interval, map, merge, Observable } from 'rxjs';
import { z } from 'zod';
import { AgentClient } from '../agent/agent.client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { ClientIp, CurrentAuth, RequireReauth } from '../common/decorators';
import type { AuthContext } from '../common/types';
import { parseBody } from '../common/zod';
import { MetricsHub } from './metrics.hub';

const processQuery = z.object({
  sortBy: z.enum(['cpu', 'memory']).default('cpu'),
  limit: z.coerce.number().int().min(1).max(500).default(50),
});
const historyQuery = z.object({ sinceTs: z.coerce.number().int().min(0).optional() });
const rebootSchema = z.object({
  confirm: z.string().min(1, 'Onay için sunucu adını yazın.'),
  delaySeconds: z.number().int().min(0).max(300).default(5),
});

@Controller('system')
export class SystemController {
  constructor(
    private readonly agent: AgentClient,
    private readonly hub: MetricsHub,
    private readonly audit: AuditService,
  ) {}

  @Get('agent')
  async agentStatus() {
    try {
      const info = await this.agent.call('ping', {}, { timeoutMs: 3000 });
      return { connected: true, ...info };
    } catch (err) {
      return { connected: false, message: err instanceof AppError ? err.message : 'Agent yanıt vermiyor.' };
    }
  }

  @Get('info')
  info() {
    return this.agent.call('system.info', {});
  }

  @Get('metrics')
  metrics() {
    return this.agent.call('system.metrics', {});
  }

  @Get('metrics/history')
  history(@Query() query: unknown) {
    const q = parseBody(historyQuery, query);
    return this.agent.call('system.metrics.history', q.sinceTs ? { sinceTs: q.sinceTs } : {});
  }

  /** Server-Sent Events: ~2 sn aralıkla canlı metrik. 25 sn'de bir keep-alive gönderilir. */
  @Sse('metrics/stream')
  stream(): Observable<MessageEvent> {
    const events = this.hub.stream$.pipe(map((e): MessageEvent => ({ type: e.type, data: e.type === 'sample' ? e.sample : { message: e.message } })));
    const keepAlive = interval(25_000).pipe(map((): MessageEvent => ({ type: 'ping', data: {} })));
    return merge(events, keepAlive);
  }

  @Get('disks')
  disks() {
    return this.agent.call('system.disks', {});
  }

  @Get('processes')
  processes(@Query() query: unknown) {
    const q = parseBody(processQuery, query);
    return this.agent.call('system.processes', q);
  }

  @Get('services')
  services() {
    return this.agent.call('service.list', {});
  }

  @RequireReauth()
  @Post('reboot')
  @HttpCode(202)
  async reboot(@CurrentAuth() auth: AuthContext, @ClientIp() ip: string, @Body() body: unknown) {
    const { confirm, delaySeconds } = parseBody(rebootSchema, body);
    const info = await this.agent.call('system.info', {});
    if (confirm.trim() !== info.hostname) {
      throw new AppError('VALIDATION_ERROR', `Onay metni sunucu adıyla (${info.hostname}) eşleşmiyor.`);
    }
    try {
      const result = await this.agent.call('system.reboot', { delaySeconds });
      await this.audit.record({ action: 'system.reboot', status: AuditStatus.SUCCESS, userId: auth.userId, username: auth.username, ip, target: info.hostname });
      return result;
    } catch (err) {
      await this.audit.record({ action: 'system.reboot', status: AuditStatus.FAILURE, userId: auth.userId, username: auth.username, ip, target: info.hostname, message: (err as Error).message });
      throw err;
    }
  }
}
