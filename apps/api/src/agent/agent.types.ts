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
  kind: 'static' | 'php' | 'proxy';
  spa?: boolean;
  proxyPort?: number;
  maxBodyMb?: number;
}

export interface PhpSettings {
  memoryLimitMb: number;
  uploadMaxMb: number;
  maxExecutionTime: number;
  maxChildren: number;
  displayErrors: boolean;
}

export interface PhpVersion {
  version: string;
  service: string;
  running: boolean;
}

export interface RuntimeInfo {
  id: string;
  kind: 'node' | 'python';
  version: string;
  label: string;
  binDir: string;
  managed: boolean;
}

export interface AppSpec {
  name: string;
  rootPath: string;
  appDir: string;
  runtime: string;
  command: string[];
  port: number;
  env: Record<string, string>;
  restart: boolean;
}

export interface AppStatusInfo {
  unit: string;
  exists: boolean;
  activeState: string;
  subState: string;
  mainPid: number;
  since?: string;
  memoryBytes: number;
  restarts: number;
  enabled: boolean;
}

export interface DeployParams {
  name: string;
  rootPath: string;
  appDir: string;
  runtime: string;
  nodeRuntime: string;
  git: { url: string; branch: string; username?: string; token?: string } | null;
  install: { composer: boolean; npm: boolean; pip: boolean };
  buildCommands: string[][];
  env: Record<string, string>;
  restartApp: boolean;
}

export interface JobStatus {
  id: string;
  kind: string;
  state: 'running' | 'succeeded' | 'failed';
  log: string;
  nextOffset: number;
  truncated: boolean;
  error?: string;
  result?: unknown;
  startedAt: string;
  finishedAt?: string;
}

export interface UploadParams {
  name: string;
  rootPath: string;
  dest: string;
  source: string;
  kind: 'zip' | 'file';
  fileName?: string;
  stripTop: boolean;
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
  'php.versions': { params: Record<string, never>; result: PhpVersion[] };
  'php.pool.apply': {
    params: { name: string; rootPath: string; version: string; settings: PhpSettings; env: Record<string, string> };
    result: { ok: boolean };
  };
  'php.pool.remove': { params: { name: string }; result: { ok: boolean } };
  'runtime.list': { params: Record<string, never>; result: RuntimeInfo[] };
  'runtime.node.install': { params: { major: number }; result: { jobId: string } };
  'app.apply': { params: AppSpec; result: { unit: string; changed: boolean } };
  'app.action': { params: { name: string; action: 'start' | 'stop' | 'restart' }; result: { ok: boolean } };
  'app.status': { params: { name: string }; result: AppStatusInfo };
  'app.logs': { params: { name: string; lines: number }; result: { log: string } };
  'app.remove': { params: { name: string }; result: { ok: boolean } };
  'site.deploy': { params: DeployParams; result: { jobId: string } };
  'site.upload': { params: UploadParams; result: { files: number; bytes: number } };
  'job.status': { params: { id: string; offset: number }; result: JobStatus };
  'job.cancel': { params: { id: string }; result: { ok: boolean } };
  'port.check': { params: { port: number }; result: { free: boolean } };
}
