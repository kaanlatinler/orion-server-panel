import { z } from 'zod';

/** API tarafındaki kurallarla aynı istemci doğrulamaları. Son kontrol her zaman sunucudadır. */

const SAFE_SEG = /^[A-Za-z0-9._-]{1,128}$/;
const RESERVED_DIRS = new Set(['logs', '.home', 'tmp', 'venv']);

export const appDirSchema = z
  .string()
  .trim()
  .min(1, 'Dizin gerekli (ör. public_html veya app).')
  .max(255)
  .refine((v) => {
    const segs = v.replace(/^\/+|\/+$/g, '').split('/');
    return segs.every((s) => SAFE_SEG.test(s) && s !== '.' && s !== '..');
  }, 'Site kökü altında bir klasör olmalı; yalnızca harf, rakam, nokta, tire, alt çizgi ve / kullanılabilir.')
  .refine((v) => !RESERVED_DIRS.has(v.replace(/^\/+/, '').split('/')[0]!), 'logs, tmp, venv ve .home dizinleri kullanılamaz.');

const FORBIDDEN = /(&&|\|\||[|;<>`]|\$\()/;

export const commandSchema = z
  .string()
  .trim()
  .min(1, 'Komut boş olamaz.')
  .max(1024, 'Komut çok uzun.')
  .refine((v) => !/[\x00-\x1f\x7f]/.test(v), 'Komut kontrol karakteri içeremez.')
  .refine((v) => {
    let q: string | null = null;
    for (const ch of v) {
      if (q) {
        if (ch === q) q = null;
      } else if (ch === '"' || ch === "'") q = ch;
    }
    return q === null;
  }, 'Kapanmamış tırnak.')
  .refine((v) => !FORBIDDEN.test(v.replace(/"[^"]*"|'[^']*'/g, '')), '&&, |, ;, >, < gibi shell operatörleri desteklenmez. Her komutu ayrı satıra yazın.');

export const gitUrlSchema = z
  .string()
  .trim()
  .regex(/^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?\/[A-Za-z0-9._~%/+-]+$/, 'https://github.com/kullanici/depo.git biçiminde girin. Kullanıcı adı veya token adrese yazılmamalı.')
  .refine((v) => !v.includes('..'), 'Geçersiz adres.');

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const RESERVED_ENV = new Set(['PORT', 'HOST', 'HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'LD_PRELOAD', 'LD_LIBRARY_PATH']);

export function validateEnvKey(k: string): string | null {
  if (!ENV_KEY.test(k)) return `${k || '(boş)'}: ad harf veya _ ile başlamalı, yalnızca harf, rakam ve _ içermeli.`;
  if (RESERVED_ENV.has(k) || k.startsWith('SYSTEMD_')) return `${k} panel tarafından yönetilir.`;
  return null;
}

/** "ANAHTAR=değer" satırlarını ayrıştırır. Boş satırlar ve # yorumları atlanır; değer çevresindeki tırnaklar kaldırılır. */
export function parseEnvText(text: string): { env: Record<string, string> } | { error: string } {
  const env: Record<string, string> = {};
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) return { error: `${i + 1}. satır ANAHTAR=değer biçiminde olmalı.` };
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.slice(1, -1);
    const err = validateEnvKey(key);
    if (err) return { error: `${i + 1}. satır: ${err}` };
    if (value.length > 8192) return { error: `${i + 1}. satır: değer en fazla 8192 karakter olabilir.` };
    env[key] = value;
  }
  if (Object.keys(env).length > 200) return { error: 'En fazla 200 ortam değişkeni tanımlanabilir.' };
  return { env };
}
