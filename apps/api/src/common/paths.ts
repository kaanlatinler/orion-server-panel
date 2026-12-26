import { posix } from 'node:path';
import { z } from 'zod';

/** Sunucudaki mutlak yol. Asıl denetim (sembolik bağlantı, korunan yollar) agent'ta yapılır. */
export const absPath = z
  .string({ required_error: 'Yol gerekli.' })
  .min(1, 'Yol gerekli.')
  .max(4096)
  .refine((v) => v.startsWith('/'), 'Yol / ile başlamalı.')
  .refine((v) => !/[\x00-\x1f\x7f]/.test(v), 'Yol geçersiz karakter içeriyor.')
  .refine((v) => !v.split('/').includes('..'), 'Üst dizine (..) çıkılamaz.')
  .transform((v) => (v === '/' ? '/' : posix.normalize(v).replace(/\/+$/, '') || '/'));
