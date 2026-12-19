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
  }).strict().default({}),
  'security.ipAllowlist': z
    .array(z.string().trim().refine(isValidCidr, (v) => ({ message: `Geçersiz IP/CIDR: ${v}` })))
    .max(64, 'En fazla 64 kayıt eklenebilir.')
    .default([]),
} as const;

export type SettingKey = keyof typeof settingSchemas;
export type SettingValue<K extends SettingKey> = z.output<(typeof settingSchemas)[K]>;
