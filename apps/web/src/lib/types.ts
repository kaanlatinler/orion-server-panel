export type { MetricsSample, SystemInfo, DiskUsage, ProcessInfo, ServiceStatus } from '@api-types/agent/agent.types';

export interface PublicUser {
  id: string;
  username: string;
  email: string | null;
  displayName: string | null;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
  passwordChangedAt: string;
}

export interface MeResponse {
  user: PublicUser;
  session: { id: string; reauthValid: boolean };
  csrfToken: string;
}

export interface DashboardSummary {
  domains: number;
  subdomains: number;
  activeWebsites: number;
  runningNodeApps: number;
  databases: number;
  ssl: { total: number; active: number; expiringSoon: number; failed: number };
}

export interface AgentStatus {
  connected: boolean;
  version?: string;
  platform?: string;
  capabilities?: string[];
  message?: string;
}

export interface SessionItem {
  id: string;
  ip: string;
  userAgent: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

export interface AuditLogItem {
  id: string;
  username: string | null;
  ip: string | null;
  action: string;
  target: string | null;
  status: 'SUCCESS' | 'FAILURE';
  message: string | null;
  createdAt: string;
}

export interface PanelSettings {
  general: {
    panelUrl: string;
    serverHostname: string;
    defaultSiteRoot: string;
    defaultPhpVersion: string;
    defaultNodeVersion: string;
    publicIpv4: string;
    publicIpv6: string;
  };
  ssl: SslSettings;
  security: { ipAllowlist: string[]; currentIp: string };
}

export type SiteKind = 'domain' | 'subdomain';
export type SiteStatus = 'PROVISIONING' | 'ACTIVE' | 'DISABLED' | 'ERROR';
export type SslStatus = 'NONE' | 'PENDING' | 'ACTIVE' | 'EXPIRING' | 'EXPIRED' | 'FAILED';

export interface CertificateInfo {
  id: string;
  hostname: string;
  names: string[];
  issuer: string | null;
  status: SslStatus;
  staging: boolean;
  autoRenew: boolean;
  issuedAt: string | null;
  expiresAt: string | null;
  lastError: string | null;
  lastCheckedAt: string | null;
}

export interface SiteBase {
  id: string;
  hostname: string;
  displayName: string;
  rootPath: string;
  documentRoot: string;
  relativeDocumentRoot: string;
  status: SiteStatus;
  sslStatus: SslStatus;
  forceHttps: boolean;
  hsts: boolean;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  technology: string;
  certificate: CertificateInfo | null;
}

export interface SubdomainItem extends SiteBase {
  label: string;
  domainId: string;
  domainName: string;
}

export interface DomainItem extends SiteBase {
  withWww: boolean;
  subdomainCount: number;
}

export interface DomainDetail extends DomainItem {
  subdomains: SubdomainItem[];
}

export interface ServerAddresses {
  ipv4: string | null;
  ipv6: string | null;
  source: 'settings' | 'detected';
  privateIpv4: boolean;
}

export interface DnsRecord {
  type: 'A' | 'AAAA';
  host: string;
  name: string;
  value: string;
}

export interface PrecheckResult {
  name: string;
  dnsIps: string[];
  dnsOk: boolean;
  dnsError?: string;
  httpOk: boolean;
  httpError?: string;
}

export interface SslListItem {
  kind: SiteKind;
  id: string;
  hostname: string;
  displayName: string;
  siteStatus: SiteStatus;
  sslStatus: SslStatus;
  forceHttps: boolean;
  certificate: CertificateInfo | null;
}

export interface SslSettings {
  email: string;
  staging: boolean;
  autoRenew: boolean;
}
