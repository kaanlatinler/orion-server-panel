import { z } from 'zod';
import { isValidCidr } from './ip-allowlist';

const hostnameRe = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/i;

export const settingSchemas = {
  'panel.general': z.object({
    panelUrl: z.string().url('Geçerli bir URL girin.').max(255).or(z.literal('')).default(''),
    serverHostname: z.string().regex(hostnameRe, 'Geçerli bir hostname girin.').or(z.literal('')).default(''),
    defaultSiteRoot: z
      .string()
      .regex(/^\/(?:[a-zA-Z0-9._-]+\/?)+$/, 'Mutlak ve güvenli bir dizin yolu girin.')
      .refine((v) => !v.split('/').includes('..'), 'Yol ".." içeremez.')
      .default('/var/www'),
    defaultPhpVersion: z.string().regex(/^\d\.\d$/, 'Örn. 8.3').default('8.3'),
    defaultNodeVersion: z.string().regex(/^\d{2}$/, 'Örn. 22').default('22'),
    /** NAT arkasındaki sunucular için DNS kayıtlarında gösterilecek genel IP (boşsa otomatik algılanır). */
    publicIpv4: z.string().ip({ version: 'v4', message: 'Geçerli bir IPv4 adresi girin.' }).or(z.literal('')).default(''),
    publicIpv6: z.string().ip({ version: 'v6', message: 'Geçerli bir IPv6 adresi girin.' }).or(z.literal('')).default(''),
  }).strict().default({}),
  'ssl.general': z
    .object({
      email: z.string().trim().email('Geçerli bir e-posta adresi girin.').or(z.literal('')).default(''),
      /** Let's Encrypt test ortamı (tarayıcıda güvenilmez sertifika üretir, limitlere takılmaz). */
      staging: z.boolean().default(false),
      autoRenew: z.boolean().default(true),
    })
    .strict()
    .default({}),
  'security.ipAllowlist': z
    .array(z.string().trim().refine(isValidCidr, (v) => ({ message: `Geçersiz IP/CIDR: ${v}` })))
    .max(64, 'En fazla 64 kayıt eklenebilir.')
    .default([]),
  'backup.general': z
    .object({
      /** Her site / veritabanı için saklanacak manuel + otomatik yedek sayısı. */
      retention: z.number().int().min(1, 'En az 1.').max(100, 'En fazla 100.').default(7),
      scheduleEnabled: z.boolean().default(false),
      /** Sunucu saatine göre otomatik yedek saati (0-23). */
      scheduleHour: z.number().int().min(0).max(23).default(3),
      includeSites: z.boolean().default(true),
      includeDatabases: z.boolean().default(true),
      /** Panel dışında kurulmuş siteler. */
      includeExternal: z.boolean().default(true),
      /** Nginx, SSL, PHP vb. sunucu yapılandırması. */
      includeConfig: z.boolean().default(true),
    })
    .strict()
    .default({}),
  /** İç durum: son otomatik yedek günü (YYYY-MM-DD). */
  'backup.state': z.object({ lastScheduledDate: z.string().max(10).default('') }).strict().default({}),
} as const;

export type SettingKey = keyof typeof settingSchemas;
export type SettingValue<K extends SettingKey> = z.output<(typeof settingSchemas)[K]>;
