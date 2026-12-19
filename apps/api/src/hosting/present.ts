import { domainToUnicode } from 'node:url';
import type { Application, Certificate, Website } from '@prisma/client';
import { relativeDocumentRoot } from './hostname';

export function presentCert(c: Certificate | null | undefined) {
  if (!c) return null;
  return {
    id: c.id,
    hostname: c.hostname,
    names: c.names as string[],
    issuer: c.issuer,
    status: c.status,
    staging: c.staging,
    autoRenew: c.autoRenew,
    issuedAt: c.issuedAt,
    expiresAt: c.expiresAt,
    lastError: c.lastError,
    lastCheckedAt: c.lastCheckedAt,
  };
}

export function displayHost(ascii: string): string {
  return domainToUnicode(ascii) || ascii;
}

interface SiteRow {
  id: string;
  rootPath: string;
  documentRoot: string;
  status: string;
  sslStatus: string;
  forceHttps: boolean;
  hsts: boolean;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  certificate?: Certificate | null;
  website?: (Website & { application?: Application | null }) | null;
}

const RUNTIME_LABEL: Record<string, string> = { node: 'Node.js', python: 'Python' };

/** Sitenin kullandığı teknolojiyi okunur biçimde döndürür. */
export function technologyOf(w: SiteRow['website']): string {
  if (!w) return 'Static';
  switch (w.type) {
    case 'PHP':
      return w.laravel ? `Laravel (PHP ${w.phpVersion ?? ''})`.replace(' )', ')') : `PHP ${w.phpVersion ?? ''}`.trim();
    case 'NODE':
    case 'PYTHON': {
      const id = w.application?.runtimeId ?? '';
      const [kind, ver] = id.split(':');
      return `${RUNTIME_LABEL[kind ?? ''] ?? w.type} ${ver === 'system' ? '' : (ver ?? '')}`.trim();
    }
    default:
      return w.spa ? 'Static (SPA)' : 'Static';
  }
}

export function presentSiteBase(row: SiteRow, hostname: string) {
  return {
    id: row.id,
    hostname,
    displayName: displayHost(hostname),
    rootPath: row.rootPath,
    documentRoot: row.documentRoot,
    relativeDocumentRoot: relativeDocumentRoot(row.rootPath, row.documentRoot),
    status: row.status,
    sslStatus: row.sslStatus,
    forceHttps: row.forceHttps,
    hsts: row.hsts,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    technology: technologyOf(row.website),
    website: row.website ? { id: row.website.id, type: row.website.type, status: row.website.status, source: row.website.source } : null,
    certificate: presentCert(row.certificate),
  };
}
