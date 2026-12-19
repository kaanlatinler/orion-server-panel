import { z } from 'zod';

const isoDate = z
  .string()
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Geçersiz tarih.')
  .transform((v) => new Date(v).toISOString().replace(/\.\d{3}Z$/, 'Z'));

/** Ortak log sorgusu (query string). Arama metni agent içinde düz metin olarak aranır. */
export const logQuerySchema = z
  .object({
    lines: z.coerce.number().int().min(1).max(5000).default(500),
    since: isoDate.optional(),
    until: isoDate.optional(),
    grep: z.string().max(200).optional(),
    minLevel: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  })
  .strict();

export const journalQuerySchema = logQuerySchema.extend({
  cursor: z
    .string()
    .regex(/^[A-Za-z0-9=;_-]{1,512}$/, 'Geçersiz cursor.')
    .optional(),
});

export const fileQuerySchema = logQuerySchema.extend({
  offset: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  inode: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
});

/** Boş metinleri (ör. ?grep=) yok sayar. */
export function dropEmpty(query: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim() === '') continue;
      out[k] = v;
    }
  }
  return out;
}
