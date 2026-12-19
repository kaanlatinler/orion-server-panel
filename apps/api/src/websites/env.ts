import { z } from 'zod';

const RESERVED = new Set(['PORT', 'HOST', 'HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'LD_PRELOAD', 'LD_LIBRARY_PATH']);

export const envSchema = z
  .record(
    z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'Ortam değişkeni adı harf/alt çizgi ile başlamalı, yalnızca harf, rakam ve _ içermeli.'),
    z
      .string()
      .max(8192, 'Değer en fazla 8192 karakter olabilir.')
      .refine((v) => !/[\x00\r\n]/.test(v), 'Değer satır sonu içeremez.'),
  )
  .superRefine((env, ctx) => {
    const keys = Object.keys(env);
    if (keys.length > 200) ctx.addIssue({ code: 'custom', message: 'En fazla 200 ortam değişkeni tanımlanabilir.' });
    for (const k of keys) {
      if (RESERVED.has(k) || k.startsWith('SYSTEMD_')) ctx.addIssue({ code: 'custom', path: [k], message: `${k} panel tarafından yönetilir.` });
    }
  });

export type EnvVars = z.infer<typeof envSchema>;
