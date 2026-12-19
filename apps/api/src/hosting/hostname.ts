import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { posix } from 'node:path';
import { AppError } from '../common/app-error';

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const PATH_SEG = /^[A-Za-z0-9._-]{1,128}$/;

/** Agent'taki hosting.ValidHostname ile aynı kurallar. */
export function isValidHostname(h: string): boolean {
  if (!h || h.length > 253 || h !== h.toLowerCase()) return false;
  const labels = h.split('.');
  if (labels.length < 2) return false;
  if (!labels.every((l) => LABEL.test(l))) return false;
  return TLD.test(labels[labels.length - 1]!);
}

/**
 * Kullanıcı girdisini ASCII (punycode) alan adına çevirir: "Örnek.com.tr." -> "xn--rnek-zoa.com.tr".
 * http://, yol, port veya joker karakter içeren girdileri reddeder.
 */
export function normalizeHostname(input: string): string {
  const raw = input.trim().toLowerCase().replace(/\.$/, '');
  if (/[/:@*?#\s]/.test(raw)) {
    throw new AppError('VALIDATION_ERROR', 'Yalnızca alan adını girin (http://, yol veya port olmadan). Örn: ornek.com.tr');
  }
  if (isIP(raw)) throw new AppError('VALIDATION_ERROR', 'IP adresi değil, alan adı girin.');
  const ascii = domainToASCII(raw);
  if (!ascii || !isValidHostname(ascii)) {
    throw new AppError('VALIDATION_ERROR', `Geçersiz alan adı: ${input.trim()}`);
  }
  return ascii;
}

/** Alt alan adı etiketi: "api", "admin" gibi tek seviye. */
export function normalizeLabel(input: string): string {
  const raw = input.trim().toLowerCase();
  const ascii = domainToASCII(`${raw}.example.com`)?.split('.')[0] ?? '';
  if (!ascii || raw.includes('.') || !LABEL.test(ascii)) {
    throw new AppError('VALIDATION_ERROR', 'Alt alan adı yalnızca harf, rakam ve tire içerebilir (örn. api, admin, test).');
  }
  return ascii;
}

/**
 * Site köküne göre göreli document root yolunu doğrular ve mutlak yola çevirir.
 * Örn. ("/var/www/a.com", "public_html/public") -> "/var/www/a.com/public_html/public"
 */
export function resolveDocumentRoot(rootPath: string, relative: string): string {
  const rel = relative.trim().replace(/^\/+|\/+$/g, '');
  if (!rel) throw new AppError('VALIDATION_ERROR', 'Document root boş olamaz; site kökü yerine bir alt klasör seçin (örn. public_html).');
  const segs = rel.split('/');
  if (segs.some((s) => !PATH_SEG.test(s) || s === '.' || s === '..')) {
    throw new AppError('VALIDATION_ERROR', 'Document root yalnızca harf, rakam, nokta, tire ve alt çizgi içeren klasör adlarından oluşabilir.');
  }
  if (segs[0] === 'logs') throw new AppError('VALIDATION_ERROR', 'Document root logs klasörü olamaz.');
  return posix.join(rootPath, ...segs);
}

/** Mutlak document root'u site köküne göre göreli gösterime çevirir. */
export function relativeDocumentRoot(rootPath: string, documentRoot: string): string {
  return posix.relative(rootPath, documentRoot) || '.';
}
