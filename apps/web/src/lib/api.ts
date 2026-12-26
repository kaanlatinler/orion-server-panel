/**
 * Orion API istemcisi. Tüm istekler aynı kökene (/api/v1) gider; çerezler otomatik taşınır.
 * Durum değiştiren isteklere X-Orion-Client ve X-CSRF-Token başlıkları eklenir.
 */

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

type ReauthHandler = () => Promise<boolean>;
let reauthHandler: ReauthHandler | null = null;

/** Yeniden doğrulama penceresini açan global işleyiciyi kaydeder (ReauthProvider). */
export function setReauthHandler(handler: ReauthHandler | null): void {
  reauthHandler = handler;
}

function readCookie(name: string): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : '';
}

const SAFE = new Set(['GET', 'HEAD']);

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** REAUTH_REQUIRED durumunda otomatik parola penceresi açılmasın. */
  noReauthPrompt?: boolean;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (!SAFE.has(method)) {
    headers['x-orion-client'] = 'web';
    headers['x-csrf-token'] = readCookie('orion_csrf');
  }
  if (opts.body !== undefined) headers['content-type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK_ERROR', 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.');
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: unknown }; requestId?: string } | null) ?? {};
    const apiErr = new ApiError(
      res.status,
      err.error?.code ?? 'HTTP_ERROR',
      err.error?.message ?? `İstek başarısız oldu (HTTP ${res.status}).`,
      err.error?.details,
      err.requestId,
    );

    if (apiErr.code === 'UNAUTHORIZED' && typeof window !== 'undefined' && !path.startsWith('/auth/login')) {
      const next = encodeURIComponent(window.location.pathname);
      window.location.assign(`/login?next=${next}`);
    }
    if (apiErr.code === 'REAUTH_REQUIRED' && !opts.noReauthPrompt && reauthHandler) {
      const ok = await reauthHandler();
      if (ok) return api<T>(path, { ...opts, noReauthPrompt: true });
    }
    throw apiErr;
  }
  return data as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Beklenmeyen bir hata oluştu.';
}

/** İndirme/yükleme gibi api() dışındaki istekler öncesinde parola doğrulamasını tazeler. */
export async function ensureReauth(): Promise<void> {
  await api('/auth/reauth');
}

/** Parola doğrulaması isteyen bir adresten dosya indirir. */
export async function startDownload(path: string): Promise<void> {
  await ensureReauth();
  window.location.assign(`/api/v1${path}`);
}
