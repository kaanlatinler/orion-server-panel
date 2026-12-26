import { Inject, Injectable, Logger } from '@nestjs/common';
import { IncomingMessage, request, RequestOptions } from 'node:http';
import { AppError } from '../common/app-error';
import { APP_CONFIG, AppConfig } from '../config/config';
import type { AgentOps, BackupFileKind } from './agent.types';

interface AgentResponse<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string };
}

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/**
 * Orion Agent istemcisi. Agent yalnızca adı tanımlı işlemleri (op) kabul eder;
 * burada da yalnızca AgentOps içinde tanımlı işlemler tipli olarak çağrılabilir.
 */
@Injectable()
export class AgentClient {
  private readonly logger = new Logger(AgentClient.name);
  private readonly target: Pick<RequestOptions, 'socketPath' | 'host' | 'port'>;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.target = AgentClient.parseUrl(config.agent.url);
  }

  static parseUrl(url: string): Pick<RequestOptions, 'socketPath' | 'host' | 'port'> {
    if (url.startsWith('unix://')) {
      const socketPath = url.slice('unix://'.length);
      if (!socketPath.startsWith('/')) throw new Error('AGENT_URL: unix socket yolu mutlak olmalı');
      return { socketPath };
    }
    const u = new URL(url);
    if (u.protocol !== 'http:') throw new Error('AGENT_URL yalnızca unix:// veya http:// olabilir');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
      throw new Error('AGENT_URL yalnızca yerel adrese (127.0.0.1) işaret edebilir');
    }
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || 80) };
  }

  async call<K extends keyof AgentOps>(
    op: K,
    params: AgentOps[K]['params'],
    opts: { timeoutMs?: number } = {},
  ): Promise<AgentOps[K]['result']> {
    const body = JSON.stringify({ op, params });
    const timeoutMs = opts.timeoutMs ?? this.config.agent.timeoutMs;

    const raw = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = request(
        {
          ...this.target,
          method: 'POST',
          path: '/v1/call',
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
            authorization: `Bearer ${this.config.agent.token}`,
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > MAX_RESPONSE_BYTES) {
              req.destroy(new Error('Agent yanıtı çok büyük'));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error(`Agent zaman aşımı (${timeoutMs} ms)`)));
      req.on('error', reject);
      req.end(body);
    }).catch((err: NodeJS.ErrnoException) => {
      this.logger.warn(`Agent bağlantı hatası (${op}): ${err.message}`);
      throw new AppError('AGENT_UNAVAILABLE', 'Sunucu ajanına (Orion Agent) ulaşılamıyor. Servisin çalıştığını kontrol edin.');
    });

    let parsed: AgentResponse<AgentOps[K]['result']>;
    try {
      parsed = JSON.parse(raw.text) as AgentResponse<AgentOps[K]['result']>;
    } catch {
      throw new AppError('AGENT_ERROR', `Agent geçersiz yanıt döndürdü (HTTP ${raw.status}).`);
    }
    if (!parsed.ok) {
      const code = parsed.error?.code ?? 'UNKNOWN';
      const message = parsed.error?.message ?? 'Bilinmeyen agent hatası';
      if (code === 'INVALID_PARAMS') throw new AppError('VALIDATION_ERROR', message);
      if (code === 'NOT_FOUND') throw new AppError('NOT_FOUND', message);
      throw new AppError('AGENT_ERROR', message, { agentCode: code });
    }
    return parsed.data as AgentOps[K]['result'];
  }

  /** Yedek dosyasını agent'tan akış olarak açar. Yol yalnızca tür ve kimlikten oluşur. */
  openBackup(kind: BackupFileKind, id: string): Promise<IncomingMessage> {
    if (!/^c[a-z0-9]{20,32}$/.test(id)) return Promise.reject(new AppError('VALIDATION_ERROR', 'Geçersiz yedek kimliği.'));
    return this.open(`/v1/backups/${kind}/${id}`);
  }

  /** Sunucudaki dosyayı (tek dosya) veya seçimi (ZIP) akış olarak açar. */
  openRootDownload(paths: string[], range?: string): Promise<IncomingMessage> {
    return this.open(`/v1/rootfs/download?${paths.map((p) => `path=${encodeURIComponent(p)}`).join('&')}`, range);
  }

  private open(path: string, range?: string): Promise<IncomingMessage> {
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        { ...this.target, method: 'GET', path, headers: { authorization: `Bearer ${this.config.agent.token}`, ...(range ? { range } : {}) } },
        (res) => {
          if (res.statusCode === 200 || res.statusCode === 206) {
            resolve(res);
            return;
          }
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => {
            if (chunks.length < 16) chunks.push(c);
          });
          res.on('error', () => reject(new AppError('AGENT_ERROR', 'Dosya okunamadı.')));
          res.on('end', () => {
            let message = 'Dosya sunucuda bulunamadı.';
            try {
              message = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as AgentResponse<never>).error?.message ?? message;
            } catch {
              /* düz metin yanıt */
            }
            reject(new AppError(res.statusCode === 404 ? 'NOT_FOUND' : 'AGENT_ERROR', message));
          });
        },
      );
      req.on('error', () => reject(new AppError('AGENT_UNAVAILABLE', 'Sunucu ajanına (Orion Agent) ulaşılamıyor.')));
      req.end();
    });
  }
}
