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
  critical: boolean;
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

// ---------------------------------------------------------------- Faz 4: dosya yöneticisi
export interface FsEntry {
  name: string;
  type: 'file' | 'dir' | 'symlink' | 'other';
  size: number;
  mode: string;
  octal: string;
  owner: string;
  group: string;
  modTime: string;
  target?: string;
  /** Sembolik bağlantı bir dizini gösteriyor */
  targetDir?: boolean;
}

export interface FsList {
  path: string;
  entries: FsEntry[];
  truncated: boolean;
  writable: boolean;
}

export interface FsFile {
  path: string;
  size: number;
  binary: boolean;
  tooBig: boolean;
  content: string;
  mode: string;
  modTime: string;
}

export interface FsResult {
  ok: boolean;
  count?: number;
  bytes?: number;
  path?: string;
}

export interface FsParams {
  name: string;
  rootPath: string;
  path: string;
  paths?: string[];
  to?: string;
  content?: string;
  create?: boolean;
}

// ---------------------------------------------------------------- Faz 4: veritabanları
export interface DbInfo {
  name: string;
  sizeBytes: number;
  /** -1: bilinmiyor */
  tables: number;
  protected: boolean;
  charset: string;
  collation: string;
  owner?: string;
}
export interface DbUserInfo {
  user: string;
  host: string;
  protected: boolean;
  superuser: boolean;
  locked: boolean;
}
export interface DbGrantInfo {
  user: string;
  host: string;
  database: string;
  privileges: string[];
}
export type DbEngineName = 'mysql' | 'postgres';
export interface DbEngine {
  engine: DbEngineName;
  installed: boolean;
  running: boolean;
  service: string;
  error?: string;
}
export interface DbOverview {
  engine: DbEngineName;
  flavor: string;
  version: string;
  port: number;
  socket: string;
  listen: string;
  databases: DbInfo[];
  users: DbUserInfo[];
  grants: DbGrantInfo[];
}

/** Panel dışında (elle) kurulmuş Nginx sitesi. */
export interface ExternalSite {
  hostname: string;
  aliases: string[];
  /** Kayıtlı alan adı (ör. api.ornek.com.tr için ornek.com.tr) */
  domain: string;
  subdomain: boolean;
  configFile: string;
  configPaths: string[];
  enabled: boolean;
  /** Panelin kendi adresi; değiştirilemez */
  panel: boolean;
  https: boolean;
  forceHttps: boolean;
  kind: 'proxy' | 'static' | 'redirect' | 'php';
  upstream?: string;
  root?: string;
  rootExists: boolean;
  port?: number;
  service?: string;
  appDir?: string;
  certPath?: string;
  certNames: string[];
  certNotAfter?: string;
}

export interface ConfigChange {
  path: string;
  sha256?: string;
  backupId?: string;
  changed: boolean;
}
export interface NginxFile {
  path: string;
  name: string;
  group: string;
  enabled: boolean;
  owner: 'external' | 'orion' | 'panel';
  editable: boolean;
  removable: boolean;
  hostnames: string[];
  size: number;
  modTime: string;
  error?: string;
}
export interface NginxContent extends NginxFile {
  content: string;
  sha256: string;
}
export interface ConfigSnapshot {
  id: string;
  path: string;
  reason: string;
  size: number;
  sha256: string;
  time: string;
}
export interface CertItem {
  name: string;
  path: string;
  source: string;
  names: string[];
  issuer: string;
  notBefore: string;
  notAfter: string;
  staging: boolean;
  renewable: boolean;
  usedBy: string[];
  panel: boolean;
  error?: string;
}

// ---------------------------------------------------------------- sunucu geneli dosya yöneticisi
export interface RootList {
  path: string;
  realPath: string;
  entries: FsEntry[];
  total: number;
  hiddenCount: number;
  offset: number;
  self: FsEntry;
  writable: boolean;
  reason?: string;
  freeBytes: number;
}
export interface RootFile {
  path: string;
  realPath: string;
  size: number;
  offset: number;
  length: number;
  binary: boolean;
  content: string;
  sha256?: string;
  mode: string;
  octal: string;
  owner: string;
  group: string;
  modTime: string;
  editable: boolean;
  reason?: string;
}
export interface RootResult {
  ok: boolean;
  count: number;
  bytes?: number;
  path?: string;
  sha256?: string;
  backupId?: string;
}
export interface TrashItem {
  id: string;
  path: string;
  type: string;
  size: number;
  deletedAt: string;
}

// ---------------------------------------------------------------- yedekler
export interface ArchiveCheck {
  ok: boolean;
  type: 'archive' | 'database';
  engine?: DbEngineName;
  entries: number;
  bytes: number;
  sample: string[];
  freeBytes: number;
  error?: string;
}
export interface FoundBackup {
  path: string;
  name: string;
  type: 'archive' | 'database';
  size: number;
  modTime: string;
  owner: string;
  supported: boolean;
}
export interface ConfigPart {
  name: string;
  label: string;
  present: boolean;
  restorable: boolean;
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
  'backup.files.create': { params: { id: string; name: string; rootPath: string }; result: BackupInfo };
  'backup.database.create': { params: { id: string; engine: DbEngineName; database: string }; result: BackupInfo };
  'backup.files.restore': { params: { id: string; name: string; rootPath: string; sha256: string }; result: { ok: boolean } };
  'backup.database.restore': { params: { id: string; engine: DbEngineName; database: string; sha256: string }; result: { ok: boolean } };
  'backup.delete': { params: { id: string; kind: BackupFileKind }; result: { ok: boolean } };
  'path.stat': { params: { path: string }; result: { exists: boolean; dir: boolean; path: string } };
  'backup.path.create': { params: { id: string; path: string }; result: BackupInfo };
  'backup.path.restore': { params: { id: string; path: string; sha256: string }; result: { ok: boolean } };
  'backup.config.parts': { params: Record<string, never>; result: ConfigPart[] };
  'backup.config.create': { params: { id: string }; result: BackupInfo };
  'backup.config.restore': { params: { id: string; sha256: string; part: string }; result: { ok: boolean } };
  'backup.inspect': { params: { id: string; kind: BackupFileKind; sha256: string }; result: ArchiveCheck };
  'backup.found.list': { params: Record<string, never>; result: FoundBackup[] };
  'backup.found.inspect': { params: { path: string }; result: ArchiveCheck };
  'backup.found.restore': { params: { path: string; engine: DbEngineName; database: string }; result: { ok: boolean; bytes: number } };
  'backup.found.extract': { params: { path: string; to: string }; result: ArchiveCheck };
  'service.action': { params: { name: string; action: ServiceAction }; result: { service: ServiceStatus; message?: string } };
  'service.logs': { params: JournalQuery & { name: string }; result: JournalResult };
  'app.journal': { params: JournalQuery & { host: string }; result: JournalResult };
  'site.logs': {
    params: LogQuery & { name: string; rootPath: string; file: SiteLogFile; offset?: number; inode?: number };
    result: SiteLogResult;
  };
  'site.external.list': { params: Record<string, never>; result: ExternalSite[] };
  'site.external.update': { params: { hostname: string; root?: string; aliases?: string[] }; result: ConfigChange };
  'site.external.remove': { params: { hostname: string }; result: ConfigChange };
  'site.external.ssl.precheck': { params: { hostname: string; expectedIps: string[] }; result: PrecheckResult[] };
  'site.external.ssl.issue': { params: { hostname: string; email: string; staging: boolean; forceHttps: boolean }; result: CertItem };
  'nginx.files': { params: Record<string, never>; result: NginxFile[] };
  'nginx.read': { params: { path: string }; result: NginxContent };
  'nginx.write': { params: { path: string; content: string; sha256: string }; result: ConfigChange };
  'nginx.create': { params: { name: string; content: string; enable: boolean }; result: ConfigChange };
  'nginx.enable': { params: { path: string; enabled: boolean }; result: ConfigChange };
  'nginx.remove': { params: { path: string }; result: ConfigChange };
  'config.snapshots': { params: { path: string; limit: number }; result: ConfigSnapshot[] };
  'config.snapshot.read': { params: { id: string }; result: ConfigSnapshot & { content: string } };
  'config.snapshot.restore': { params: { id: string }; result: ConfigChange };
  'cert.list': { params: Record<string, never>; result: CertItem[] };
  'cert.renew': { params: { name: string; force: boolean }; result: CertItem };
  'cert.delete': { params: { name: string }; result: { ok: boolean } };
  'cert.attach': { params: { hostname: string; name: string; forceHttps: boolean }; result: ConfigChange };
  'rootfs.list': {
    params: { path: string; offset: number; limit: number; query: string; sort: string; desc: boolean; hidden: boolean };
    result: RootList;
  };
  'rootfs.find': { params: { path: string; query: string }; result: { entries: FsEntry[]; truncated: boolean } };
  'rootfs.read': { params: { path: string; offset: number; limit: number }; result: RootFile };
  'rootfs.write': { params: { path: string; content: string; sha256: string; create: boolean }; result: RootResult };
  'rootfs.mkdir': { params: { path: string }; result: RootResult };
  'rootfs.delete': { params: RootOp; result: RootResult };
  'rootfs.move': { params: RootOp; result: RootResult };
  'rootfs.copy': { params: RootOp; result: RootResult };
  'rootfs.chmod': { params: RootOp; result: RootResult };
  'rootfs.chown': { params: RootOp; result: RootResult };
  'rootfs.zip': { params: RootOp; result: RootResult };
  'rootfs.unzip': { params: { path: string; to: string }; result: RootResult };
  'rootfs.upload': { params: { source: string; dir: string; name: string; overwrite: boolean }; result: RootResult };
  'rootfs.accounts': { params: Record<string, never>; result: { users: string[]; groups: string[] } };
  'trash.list': { params: Record<string, never>; result: TrashItem[] };
  'trash.restore': { params: { id: string }; result: RootResult };
  'trash.purge': { params: { ids: string[] }; result: RootResult };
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
  'fs.list': { params: FsParams; result: FsList };
  'fs.read': { params: FsParams; result: FsFile };
  'fs.write': { params: FsParams; result: FsResult };
  'fs.mkdir': { params: FsParams; result: FsResult };
  'fs.delete': { params: FsParams; result: FsResult };
  'fs.rename': { params: FsParams; result: FsResult };
  'fs.zip': { params: FsParams; result: FsResult };
  'fs.unzip': { params: FsParams; result: FsResult };
  'fs.download': { params: FsParams; result: { file: string; name: string; kind: 'file' | 'zip'; size: number } };
  'db.engines': { params: Record<string, never>; result: DbEngine[] };
  'db.list': { params: { engine: DbEngineName }; result: DbOverview };
  'db.create': { params: { engine: DbEngineName; name: string; charset?: string; collation?: string; owner?: string }; result: { ok: boolean } };
  'db.alter': { params: { engine: DbEngineName; name: string; charset?: string; collation?: string; owner?: string; newName?: string }; result: { ok: boolean } };
  'db.drop': { params: { engine: DbEngineName; name: string }; result: { ok: boolean } };
  'db.user.create': { params: { engine: DbEngineName; user: string; host: string; password: string }; result: { ok: boolean } };
  'db.user.drop': { params: { engine: DbEngineName; user: string; host: string }; result: { ok: boolean } };
  'db.user.password': { params: { engine: DbEngineName; user: string; host: string; password: string }; result: { ok: boolean } };
  'db.grant': { params: { engine: DbEngineName; user: string; host: string; database: string; level: 'ALL' | 'READ' }; result: { ok: boolean } };
  'db.revoke': { params: { engine: DbEngineName; user: string; host: string; database: string }; result: { ok: boolean } };
  'db.export': { params: { engine: DbEngineName; name: string }; result: { file: string; size: number; name: string } };
  'db.import': { params: { engine: DbEngineName; name: string; source: string }; result: { ok: boolean; bytes: number } };
}

export type BackupFileKind = 'files' | 'database' | 'config';
export interface RootOp {
  paths: string[];
  to?: string;
  overwrite?: boolean;
  permanent?: boolean;
  mode?: string;
  owner?: string;
  group?: string;
  recursive?: boolean;
}

export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type SiteLogFile = 'access' | 'error' | 'php';

export interface LogQuery {
  lines?: number;
  /** RFC3339 */
  since?: string;
  until?: string;
  grep?: string;
  minLevel?: LogLevel;
}

export interface JournalQuery extends LogQuery {
  cursor?: string;
}

export interface LogLine {
  time?: string;
  level: LogLevel;
  text: string;
}

export interface JournalResult {
  lines: LogLine[];
  cursor?: string;
  truncated: boolean;
}

export interface SiteLogResult {
  lines: LogLine[];
  offset: number;
  inode: number;
  size: number;
  exists: boolean;
  truncated: boolean;
  rotated: boolean;
}

export interface BackupInfo {
  file: string;
  size: number;
  sha256: string;
}
