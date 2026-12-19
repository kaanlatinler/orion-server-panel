import { domainToUnicode } from 'node:url';
import type { Certificate } from '@prisma/client';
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
    // Faz 3'te web sitesi türüne göre (PHP, Node.js...) belirlenecek.
    technology: 'Static',
    certificate: presentCert(row.certificate),
  };
}
