import { readFileSync } from 'node:fs';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1),
  APP_SECRET: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'APP_SECRET 64 karakterlik hex olmalı (openssl rand -hex 32)'),
  AGENT_URL: z.string().default('unix:///run/orion/agent.sock'),
  AGENT_TOKEN: z.string().optional(),
  AGENT_TOKEN_FILE: z.string().optional(),
  AGENT_TIMEOUT_MS: z.coerce.number().int().min(500).default(15000),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).default(120),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).default(24),
  REAUTH_WINDOW_MINUTES: z.coerce.number().int().min(1).default(5),
  UPLOAD_DIR: z.string().regex(/^\/[A-Za-z0-9._/-]+$/).default('/var/lib/orion/uploads'),
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(4096).default(1024),
});

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  isProduction: boolean;
  host: string;
  port: number;
  secret: Buffer;
  agent: { url: string; token: string; timeoutMs: number };
  cookieSecure: boolean;
  trustProxy: number;
  session: { idleMs: number; absoluteMs: number; reauthWindowMs: number };
  upload: { dir: string; maxBytes: number };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Geçersiz ortam yapılandırması:\n${issues}`);
  }
  const e = parsed.data;

  let token = e.AGENT_TOKEN?.trim() ?? '';
  if (!token && e.AGENT_TOKEN_FILE) {
    try {
      token = readFileSync(e.AGENT_TOKEN_FILE, 'utf8').trim();
    } catch (err) {
      throw new Error(`Agent token dosyası okunamadı (${e.AGENT_TOKEN_FILE}): ${(err as Error).message}`);
    }
  }
  if (token.length < 32) {
    throw new Error('Agent token en az 32 karakter olmalı (AGENT_TOKEN veya AGENT_TOKEN_FILE).');
  }
  if (e.NODE_ENV === 'production' && !e.AGENT_URL.startsWith('unix://')) {
    throw new Error('Production ortamında Agent yalnızca Unix socket üzerinden bağlanabilir.');
  }

  return {
    env: e.NODE_ENV,
    isProduction: e.NODE_ENV === 'production',
    host: e.API_HOST,
    port: e.API_PORT,
    secret: Buffer.from(e.APP_SECRET, 'hex'),
    agent: { url: e.AGENT_URL, token, timeoutMs: e.AGENT_TIMEOUT_MS },
    cookieSecure: e.COOKIE_SECURE,
    trustProxy: e.TRUST_PROXY,
    session: {
      idleMs: e.SESSION_IDLE_MINUTES * 60_000,
      absoluteMs: e.SESSION_ABSOLUTE_HOURS * 3_600_000,
      reauthWindowMs: e.REAUTH_WINDOW_MINUTES * 60_000,
    },
    upload: { dir: e.UPLOAD_DIR, maxBytes: e.UPLOAD_MAX_MB * 1024 * 1024 },
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
