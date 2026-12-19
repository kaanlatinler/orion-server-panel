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
  };
  security: { ipAllowlist: string[]; currentIp: string };
}
