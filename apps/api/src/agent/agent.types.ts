/** Agent işlemlerinin tip sözleşmesi. Go tarafındaki agent/internal/ops ile birebir uyumlu olmalı. */

export interface SystemInfo {
  hostname: string;
  os: string;
  platform: string;
  platformVersion: string;
  kernelVersion: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  cpuThreads: number;
  memoryTotal: number;
  swapTotal: number;
  diskTotal: number;
  bootTime: number;
  uptimeSeconds: number;
  serverTime: string;
  timezone: string;
  ipv4: string[];
  ipv6: string[];
  virtualization: string;
}

export interface DiskUsage {
  mountpoint: string;
  device: string;
  fstype: string;
  total: number;
  used: number;
  free: number;
  usedPercent: number;
}

export interface MetricsSample {
  ts: number;
  cpuPercent: number;
  perCpu: number[];
  load1: number;
  load5: number;
  load15: number;
  memTotal: number;
  memUsed: number;
  memAvailable: number;
  memPercent: number;
  swapTotal: number;
  swapUsed: number;
  diskTotal: number;
  diskUsed: number;
  diskPercent: number;
  netRxBytesPerSec: number;
  netTxBytesPerSec: number;
  netRxTotal: number;
  netTxTotal: number;
  diskReadBytesPerSec: number;
  diskWriteBytesPerSec: number;
}

export interface ProcessInfo {
  pid: number;
  name: string;
  user: string;
  cpuPercent: number;
  memPercent: number;
  rss: number;
  status: string;
  command: string;
  startedAt: number;
}

export interface ServiceStatus {
  name: string;
  description: string;
  loadState: string;
  activeState: string;
  subState: string;
  enabled: string;
  mainPid: number;
  memoryBytes: number;
  since: string;
  installed: boolean;
}

export interface SiteSpec {
  name: string;
  serverNames: string[];
  rootPath: string;
  documentRoot: string;
  enabled: boolean;
  ssl: boolean;
  forceHttps: boolean;
  hsts: boolean;
  kind: 'static';
}

export interface CertInfo {
  exists: boolean;
  names: string[];
  issuer: string;
  notBefore: string;
  notAfter: string;
  staging: boolean;
}

export interface PrecheckResult {
  name: string;
  dnsIps: string[];
  dnsOk: boolean;
  dnsError?: string;
  httpOk: boolean;
  httpError?: string;
}

export interface AgentOps {
  ping: { params: Record<string, never>; result: { version: string; platform: string; capabilities: string[] } };
  'system.info': { params: Record<string, never>; result: SystemInfo };
  'system.metrics': { params: Record<string, never>; result: MetricsSample };
  'system.metrics.history': { params: { sinceTs?: number }; result: { intervalSeconds: number; samples: MetricsSample[] } };
  'system.disks': { params: Record<string, never>; result: DiskUsage[] };
  'system.processes': {
    params: { sortBy?: 'cpu' | 'memory'; limit?: number };
    result: { total: number; items: ProcessInfo[] };
  };
  'system.reboot': { params: { delaySeconds: number }; result: { scheduledAt: string } };
  'service.list': { params: Record<string, never>; result: ServiceStatus[] };
  'site.apply': { params: SiteSpec; result: { configPath: string; changed: boolean } };
  'site.remove': { params: { name: string; rootPath: string; archiveFiles: boolean }; result: { archivedTo?: string } };
  'ssl.info': { params: { name: string }; result: CertInfo };
  'ssl.precheck': { params: { names: string[]; expectedIps: string[] }; result: PrecheckResult[] };
  'ssl.issue': { params: { name: string; names: string[]; email: string; staging: boolean; force: boolean }; result: CertInfo };
  'ssl.renew': { params: { name: string; force: boolean }; result: CertInfo };
  'ssl.delete': { params: { name: string }; result: { ok: boolean } };
}
