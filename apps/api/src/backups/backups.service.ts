import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { AuditStatus, Backup, BackupKind, BackupTrigger, JobStatus } from '@prisma/client';
import { AgentClient } from '../agent/agent.client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { AuthContext } from '../common/types';
import { SitesService, type SiteKind } from '../hosting/sites.service';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';

export interface BackupActor {
  auth?: AuthContext;
  ip?: string;
}

export type BackupRequest =
  | { type: 'site'; siteKind: SiteKind; siteId: string; note?: string }
  | { type: 'database'; name: string; note?: string };

export interface RestoreState {
  backupId: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  message?: string;
  startedAt: string;
  finishedAt?: string;
}

const AGENT_TIMEOUT = 6 * 60 * 60 * 1000;
const PRE_RESTORE_KEEP = 3;

export function agentKind(kind: BackupKind): 'files' | 'database' {
  return kind === BackupKind.DATABASE ? 'database' : 'files';
}

/**
 * Yedekleme: işler sırayla (tek tek) arka planda çalışır; istek yalnızca kaydı oluşturur.
 * Yedek dosyaları agent tarafında root'a özel dizinde tutulur, panel yalnızca kimlik,
 * boyut ve SHA-256 bilgisini saklar. Geri yüklemeden önce her zaman mevcut durumun
 * otomatik bir yedeği alınır.
 */
@Injectable()
export class BackupsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BackupsService.name);
  private queue: Promise<unknown> = Promise.resolve();
  private readonly restores = new Map<string, RestoreState>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly sites: SitesService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  async onApplicationBootstrap() {
    // Panel kapanırken yarıda kalan işler tutarsız görünmesin.
    await this.prisma.backup
      .updateMany({
        where: { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } },
        data: { status: JobStatus.FAILED, error: 'Panel yeniden başlatıldığı için yedekleme yarıda kaldı.', finishedAt: new Date() },
      })
      .catch(() => undefined);
    if (process.env.NODE_ENV !== 'test') {
      this.timer = setInterval(() => void this.scheduleTick().catch((e: Error) => this.logger.warn(`Otomatik yedek: ${e.message}`)), 60_000);
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  restoreStates(): RestoreState[] {
    return [...this.restores.values()];
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Yedek kaydını oluşturur ve işi kuyruğa alır. `wait` true ise iş bitene kadar bekler. */
  async create(req: BackupRequest, trigger: BackupTrigger, actor: BackupActor, wait = false): Promise<Backup> {
    let record: Backup;
    if (req.type === 'site') {
      const site = await this.sites.load(req.siteKind, req.siteId);
      record = await this.prisma.backup.create({
        data: { kind: BackupKind.FILES, target: site.hostname, siteKind: site.kind, siteId: site.id, trigger, note: req.note || null },
      });
    } else {
      const db = await this.prisma.managedDatabase.findUnique({ where: { name: req.name } });
      if (!db) throw new AppError('NOT_FOUND', 'Veritabanı panel tarafından yönetilmiyor; önce Veritabanları sayfasından panele bağlayın.');
      record = await this.prisma.backup.create({ data: { kind: BackupKind.DATABASE, target: db.name, trigger, note: req.note || null } });
    }
    const job = this.enqueue(() => this.execute(record.id, actor));
    if (wait) return job;
    void job.catch(() => undefined);
    return record;
  }

  private async execute(id: string, actor: BackupActor): Promise<Backup> {
    const b = await this.prisma.backup.update({ where: { id }, data: { status: JobStatus.RUNNING } });
    try {
      let info;
      if (b.kind === BackupKind.DATABASE) {
        info = await this.agent.call('backup.database.create', { id: b.id, database: b.target }, { timeoutMs: AGENT_TIMEOUT });
      } else {
        const site = await this.sites.load(b.siteKind as SiteKind, b.siteId!);
        info = await this.agent.call('backup.files.create', { id: b.id, name: site.hostname, rootPath: site.rootPath }, { timeoutMs: AGENT_TIMEOUT });
      }
      const done = await this.prisma.backup.update({
        where: { id },
        data: { status: JobStatus.SUCCEEDED, path: info.file, sizeBytes: BigInt(info.size), sha256: info.sha256, finishedAt: new Date() },
      });
      await this.record(actor, 'backup.create', AuditStatus.SUCCESS, b, { trigger: b.trigger, size: info.size });
      await this.prune(done).catch((e: Error) => this.logger.warn(`Eski yedekler silinemedi: ${e.message}`));
      return done;
    } catch (err) {
      const message = (err as Error).message.slice(0, 2000);
      const failed = await this.prisma.backup.update({ where: { id }, data: { status: JobStatus.FAILED, error: message, finishedAt: new Date() } });
      await this.record(actor, 'backup.create', AuditStatus.FAILURE, b, { trigger: b.trigger }, message);
      this.logger.warn(`Yedek başarısız (${b.kind} ${b.target}): ${message}`);
      return failed;
    }
  }

  /** Saklama: aynı hedefin manuel/otomatik yedeklerinden yalnızca son N tanesi tutulur. */
  private async prune(latest: Backup) {
    const { retention } = await this.settings.get('backup.general');
    const groups: Array<{ triggers: BackupTrigger[]; keep: number }> = [
      { triggers: [BackupTrigger.MANUAL, BackupTrigger.SCHEDULED], keep: retention },
      { triggers: [BackupTrigger.PRE_RESTORE], keep: PRE_RESTORE_KEEP },
    ];
    for (const g of groups) {
      if (!g.triggers.includes(latest.trigger)) continue;
      const old = await this.prisma.backup.findMany({
        where: { kind: latest.kind, target: latest.target, trigger: { in: g.triggers }, status: JobStatus.SUCCEEDED },
        orderBy: { createdAt: 'desc' },
        skip: g.keep,
      });
      for (const b of old) await this.removeFile(b);
    }
  }

  private async removeFile(b: Backup) {
    await this.agent.call('backup.delete', { id: b.id, kind: agentKind(b.kind) });
    await this.prisma.backup.delete({ where: { id: b.id } });
  }

  async remove(id: string, actor: BackupActor) {
    const b = await this.get(id);
    if (b.status === JobStatus.RUNNING || b.status === JobStatus.QUEUED) throw new AppError('CONFLICT', 'Devam eden bir yedek silinemez.');
    if (this.restores.get(id)?.status === 'RUNNING') throw new AppError('CONFLICT', 'Bu yedekten geri yükleme devam ediyor.');
    try {
      await this.removeFile(b);
      await this.record(actor, 'backup.delete', AuditStatus.SUCCESS, b);
    } catch (err) {
      await this.record(actor, 'backup.delete', AuditStatus.FAILURE, b, undefined, (err as Error).message);
      throw err;
    }
  }

  async get(id: string): Promise<Backup> {
    const b = await this.prisma.backup.findUnique({ where: { id } });
    if (!b) throw new AppError('NOT_FOUND', 'Yedek bulunamadı.');
    return b;
  }

  /**
   * Geri yükleme arka planda yürür: önce hedefin mevcut hâli PRE_RESTORE olarak yedeklenir,
   * bu yedek başarısız olursa geri yükleme yapılmaz.
   */
  async restore(id: string, actor: BackupActor): Promise<RestoreState> {
    const b = await this.get(id);
    if (b.status !== JobStatus.SUCCEEDED || !b.sha256) throw new AppError('CONFLICT', 'Yalnızca tamamlanmış yedekler geri yüklenebilir.');
    if ([...this.restores.values()].some((r) => r.status === 'RUNNING')) throw new AppError('CONFLICT', 'Başka bir geri yükleme devam ediyor.');
    let req: BackupRequest;
    if (b.kind === BackupKind.DATABASE) {
      req = { type: 'database', name: b.target };
      const db = await this.prisma.managedDatabase.findUnique({ where: { name: b.target } });
      if (!db) throw new AppError('NOT_FOUND', `${b.target} veritabanı artık panelde yok. Önce aynı adla oluşturun veya panele bağlayın.`);
    } else {
      if (!b.siteKind || !b.siteId) throw new AppError('CONFLICT', 'Bu yedeğin ait olduğu site bilinmiyor.');
      const site = await this.sites.load(b.siteKind as SiteKind, b.siteId).catch(() => null);
      if (!site || site.hostname !== b.target) throw new AppError('NOT_FOUND', `${b.target} sitesi artık panelde yok. Önce siteyi aynı adla yeniden ekleyin.`);
      req = { type: 'site', siteKind: site.kind, siteId: site.id };
    }
    const state: RestoreState = { backupId: id, status: 'RUNNING', startedAt: new Date().toISOString() };
    this.restores.set(id, state);
    void this.enqueue(() => this.runRestore(b, req, actor, state)).catch(() => undefined);
    return state;
  }

  private async runRestore(b: Backup, req: BackupRequest, actor: BackupActor, state: RestoreState) {
    const finish = (status: RestoreState['status'], message?: string) => {
      Object.assign(state, { status, message, finishedAt: new Date().toISOString() });
    };
    try {
      // Kuyruk içinde olduğumuz için ön yedeği doğrudan çalıştırıyoruz.
      const pre = await this.createInline(req, actor);
      if (pre.status !== JobStatus.SUCCEEDED) {
        throw new AppError('CONFLICT', `Geri yükleme öncesi güvenlik yedeği alınamadı, işlem yapılmadı: ${pre.error ?? ''}`);
      }
      if (b.kind === BackupKind.DATABASE) {
        await this.agent.call('backup.database.restore', { id: b.id, database: b.target, sha256: b.sha256! }, { timeoutMs: AGENT_TIMEOUT });
      } else {
        const site = await this.sites.load(b.siteKind as SiteKind, b.siteId!);
        await this.agent.call('backup.files.restore', { id: b.id, name: site.hostname, rootPath: site.rootPath, sha256: b.sha256! }, { timeoutMs: AGENT_TIMEOUT });
        if (site.website?.application) {
          await this.agent.call('app.action', { name: site.hostname, action: 'restart' }).catch(() => undefined);
        }
      }
      await this.prisma.backup.update({ where: { id: b.id }, data: { restoredAt: new Date() } });
      finish('SUCCEEDED', 'Geri yüklendi. Önceki hâl otomatik olarak yedeklendi (Geri yükleme öncesi).');
      await this.record(actor, 'backup.restore', AuditStatus.SUCCESS, b, { preRestoreBackupId: pre.id });
    } catch (err) {
      const message = (err as Error).message;
      finish('FAILED', message);
      await this.record(actor, 'backup.restore', AuditStatus.FAILURE, b, undefined, message);
    }
  }

  private async createInline(req: BackupRequest, actor: BackupActor): Promise<Backup> {
    let record: Backup;
    if (req.type === 'site') {
      const site = await this.sites.load(req.siteKind, req.siteId);
      record = await this.prisma.backup.create({ data: { kind: BackupKind.FILES, target: site.hostname, siteKind: site.kind, siteId: site.id, trigger: BackupTrigger.PRE_RESTORE } });
    } else {
      record = await this.prisma.backup.create({ data: { kind: BackupKind.DATABASE, target: req.name, trigger: BackupTrigger.PRE_RESTORE } });
    }
    return this.execute(record.id, actor);
  }

  /** Otomatik yedek: ayarlanan saatte günde bir kez tüm siteler ve yönetilen veritabanları. */
  async scheduleTick(now = new Date()) {
    const cfg = await this.settings.get('backup.general');
    if (!cfg.scheduleEnabled || now.getHours() !== cfg.scheduleHour) return;
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const state = await this.settings.get('backup.state');
    if (state.lastScheduledDate === today) return;
    await this.settings.set('backup.state', { lastScheduledDate: today });
    const actor: BackupActor = {};
    if (cfg.includeSites) {
      const [domains, subs] = await Promise.all([this.prisma.domain.findMany({ select: { id: true } }), this.prisma.subdomain.findMany({ select: { id: true } })]);
      for (const d of domains) await this.create({ type: 'site', siteKind: 'domain', siteId: d.id }, BackupTrigger.SCHEDULED, actor);
      for (const s of subs) await this.create({ type: 'site', siteKind: 'subdomain', siteId: s.id }, BackupTrigger.SCHEDULED, actor);
    }
    if (cfg.includeDatabases) {
      for (const db of await this.prisma.managedDatabase.findMany({ select: { name: true } })) {
        await this.create({ type: 'database', name: db.name }, BackupTrigger.SCHEDULED, actor);
      }
    }
    this.logger.log('Otomatik yedekleme kuyruğa alındı.');
  }

  private async record(actor: BackupActor, action: string, status: AuditStatus, b: Backup, metadata?: Record<string, unknown>, message?: string) {
    await this.audit.record({
      action,
      status,
      userId: actor.auth?.userId,
      username: actor.auth?.username ?? 'sistem',
      ip: actor.ip,
      target: `${b.kind === BackupKind.DATABASE ? 'db' : 'site'}:${b.target}`,
      metadata: { backupId: b.id, ...metadata } as never,
      message,
    });
  }
}
