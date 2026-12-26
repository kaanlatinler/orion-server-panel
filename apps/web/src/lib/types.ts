import type { ExternalSite } from '@api-types/agent/agent.types';
export type { MetricsSample, SystemInfo, DiskUsage, ProcessInfo, ServiceStatus } from '@api-types/agent/agent.types';
export type {
  ArchiveCheck,
  CertItem,
  ConfigChange,
  ConfigPart,
  ConfigSnapshot,
  DbEngine,
  DbEngineName,
  FoundBackup,
  FsEntry,
  NginxContent,
  NginxFile,
  RootFile,
  RootList,
  RootResult,
  TrashItem,
} from '@api-types/agent/agent.types';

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
  metadata?: unknown;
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
  backup: BackupSettings;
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
  website: { id: string; type: 'STATIC' | 'PHP' | 'NODE' | 'PYTHON'; status: SiteStatus; source: 'UPLOAD' | 'GIT' } | null;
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

// ---------------------------------------------------------------- Faz 3: web siteleri
export type WebsiteType = 'STATIC' | 'PHP' | 'NODE' | 'PYTHON';
export type SourceType = 'UPLOAD' | 'GIT';
export type AppStatus = 'STOPPED' | 'RUNNING' | 'CRASHED' | 'UNKNOWN';
export type DeployStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface PhpSettings {
  memoryLimitMb: number;
  uploadMaxMb: number;
  maxExecutionTime: number;
  maxChildren: number;
  displayErrors: boolean;
}

export interface WebsiteItem {
  id: string;
  hostname: string;
  displayName: string;
  type: WebsiteType;
  source: SourceType;
  status: SiteStatus;
  lastError: string | null;
  lastDeployAt: string | null;
  createdAt: string;
  updatedAt: string;
  site: {
    kind: SiteKind;
    id: string;
    status: SiteStatus;
    sslStatus: SslStatus;
    rootPath: string;
    documentRoot: string;
    relativeDocumentRoot: string;
    https: boolean;
  };
  appDir: string;
  appPath: string;
  spa: boolean;
  phpVersion: string | null;
  phpSettings: PhpSettings | null;
  laravel: boolean;
  nodeRuntime: string | null;
  installDeps: boolean;
  buildCommands: string;
  /** null: kayıtlı değişkenler çözülemedi (APP_SECRET değişmiş olabilir). */
  envCount: number | null;
  application: {
    runtimeId: string;
    port: number;
    startCommand: string;
    serviceName: string;
    configured: boolean;
    status: AppStatus;
  } | null;
  git: {
    url: string;
    branch: string;
    username: string | null;
    hasToken: boolean;
    lastCommit: string | null;
    lastCommitMessage: string | null;
  } | null;
}

export interface WebsiteCandidate {
  kind: SiteKind;
  id: string;
  hostname: string;
  displayName: string;
  relativeDocumentRoot: string;
  status: SiteStatus;
}

export interface DeploymentItem {
  id: string;
  status: DeployStatus;
  trigger: string;
  commit: string | null;
  commitMessage: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface DeploymentDetail extends DeploymentItem {
  log: string | null;
}

export interface RuntimeInfo {
  id: string;
  kind: 'node' | 'python';
  version: string;
  label: string;
  binDir: string;
  managed: boolean;
}

export interface PhpVersionInfo {
  version: string;
  service: string;
  running: boolean;
}

export interface AppLiveStatus {
  unit: string;
  exists: boolean;
  activeState: string;
  subState: string;
  mainPid: number;
  since?: string;
  memoryBytes: number;
  restarts: number;
  enabled: boolean;
  status: AppStatus;
  port: number;
}

export interface ApplicationItem {
  websiteId: string;
  hostname: string;
  displayName: string;
  type: WebsiteType;
  runtimeId: string;
  port: number;
  startCommand: string;
  serviceName: string;
  configured: boolean;
  status: AppStatus;
  live: AppLiveStatus | null;
  error: string | null;
}

export interface JobStatus {
  id: string;
  kind: string;
  state: 'running' | 'succeeded' | 'failed';
  log: string;
  nextOffset: number;
  error?: string;
  result?: unknown;
}

export interface BackupSettings {
  retention: number;
  scheduleEnabled: boolean;
  scheduleHour: number;
  includeSites: boolean;
  includeDatabases: boolean;
  includeExternal: boolean;
  includeConfig: boolean;
}

/** Panel dışında kurulmuş site. */
export interface ExternalSiteItem extends ExternalSite {
  displayName: string;
  serviceState: string | null;
  certDaysLeft: number | null;
}
