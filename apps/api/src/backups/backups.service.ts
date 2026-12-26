import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { AuditStatus, Backup, BackupKind, BackupTrigger, JobStatus, Prisma, Restore } from '@prisma/client';
import { AgentClient } from '../agent/agent.client';
import type { ArchiveCheck, BackupFileKind, DbEngineName, ExternalSite } from '../agent/agent.types';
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

export type BackupRequest = (
  | { type: 'site'; siteKind: SiteKind; siteId: string }
  | { type: 'external'; hostname: string }
  | { type: 'path'; path: string }
  | { type: 'database'; engine: DbEngineName; name: string }
  | { type: 'config' }
) & { note?: string };

/** Geri yüklemeden önce gösterilen denetim sonucu. */
export interface RestoreCheck {
  ok: boolean;
  check: ArchiveCheck;
  targetExists: boolean;
  /** Geri yüklemeyi engelleyen sorunlar */
  problems: string[];
  /** Kullanıcının bilmesi gerekenler */
  notes: string[];
}

const AGENT_TIMEOUT = 6 * 60 * 60 * 1000;
const PRE_RESTORE_KEEP = 3;
const CONFIG_TARGET = 'Sunucu yapılandırması';
const NO_PANEL_SITE = new Set(['external', 'path']);

export function agentKind(kind: BackupKind): BackupFileKind {
  if (kind === BackupKind.DATABASE) return 'database';
  return kind === BackupKind.CONFIG ? 'config' : 'files';
}

/** Panel dışı sitenin yedeklenecek dizini: uygulamanın çalışma dizini, yoksa web kökü. */
export function externalSource(s: ExternalSite): string | null {
  if (s.kind === 'proxy') return s.appDir ?? null;
  return s.root ?? null;
}

/**
 * Yedekleme: işler sırayla (tek tek) arka planda çalışır; istek yalnızca kaydı oluşturur.
 * Yedek dosyaları agent tarafında root'a özel dizinde tutulur, panel yalnızca kimlik,
 * boyut ve SHA-256 bilgisini saklar. Geri yüklemeden önce her zaman mevcut durumun
 * otomatik bir yedeği alınır; geçmiş "restores" tablosunda tutulur.
 */
@Injectable()
export class BackupsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BackupsService.name);
  private queue: Promise<unknown> = Promise.resolve();
  private restoring = false;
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
    const pending = { status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } };
    await this.prisma.backup
      .updateMany({ where: pending, data: { status: JobStatus.FAILED, error: 'Panel yeniden başlatıldığı için yedekleme yarıda kaldı.', finishedAt: new Date() } })
      .catch(() => undefined);
    await this.prisma.restore
      .updateMany({
        where: pending,
        data: { status: JobStatus.FAILED, message: 'Panel yeniden başlatıldığı için sonuç bilinmiyor. Hedefi denetleyin; gerekirse “Geri yükleme öncesi” yedeğini geri yükleyin.', finishedAt: new Date() },
      })
      .catch(() => undefined);
    if (process.env.NODE_ENV !== 'test') {
      this.timer = setInterval(() => void this.scheduleTick().catch((e: Error) => this.logger.warn(`Otomatik yedek: ${e.message}`)), 60_000);
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  restores(): Promise<Restore[]> {
    return this.prisma.restore.findMany({ orderBy: { startedAt: 'desc' }, take: 200 });
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async externalSites(): Promise<ExternalSite[]> {
    return (await this.agent.call('site.external.list', {}, { timeoutMs: 60_000 })).filter((s) => !s.panel);
  }

  async listDatabases(): Promise<Array<{ engine: DbEngineName; name: string }>> {
    const out: Array<{ engine: DbEngineName; name: string }> = [];
    for (const e of await this.agent.call('db.engines', {})) {
      if (!e.running) continue;
      try {
        const o = await this.agent.call('db.list', { engine: e.engine }, { timeoutMs: 60_000 });
        for (const d of o.databases) if (!d.protected) out.push({ engine: e.engine, name: d.name });
      } catch (err) {
        this.logger.warn(`Veritabanları listelenemedi (${e.engine}): ${(err as Error).message}`);
      }
    }
    return out;
  }

  /** Yedeklenebilecek hedefler. */
  async targets() {
    const [domains, subs, external, databases, configParts] = await Promise.all([
      this.prisma.domain.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      this.prisma.subdomain.findMany({ orderBy: { fqdn: 'asc' }, select: { id: true, fqdn: true } }),
      this.externalSites().catch(() => [] as ExternalSite[]),
      this.listDatabases().catch(() => []),
      this.agent.call('backup.config.parts', {}).catch(() => []),
    ]);
    return { domains, subs, external: external.map((s) => ({ hostname: s.hostname, path: externalSource(s) })).filter((s) => s.path), databases, configParts };
  }

  private async recordData(req: BackupRequest): Promise<Omit<Prisma.BackupUncheckedCreateInput, 'trigger' | 'note'>> {
    switch (req.type) {
      case 'site': {
        const site = await this.sites.load(req.siteKind, req.siteId);
        return { kind: BackupKind.FILES, target: site.hostname, siteKind: site.kind, siteId: site.id };
      }
      case 'external': {
        const site = (await this.externalSites()).find((s) => s.hostname === req.hostname);
        if (!site) throw new AppError('NOT_FOUND', 'Site sunucuda bulunamadı.');
        const sourcePath = externalSource(site);
        if (!sourcePath) throw new AppError('VALIDATION_ERROR', 'Bu sitenin dosya dizini belirlenemedi. “Klasör” seçeneğiyle dizini kendiniz seçin.');
        return { kind: BackupKind.FILES, target: site.hostname, siteKind: 'external', sourcePath };
      }
      case 'path':
        if (req.path.length > 255) throw new AppError('VALIDATION_ERROR', 'Yol çok uzun.');
        return { kind: BackupKind.FILES, target: req.path, siteKind: 'path', sourcePath: req.path };
      case 'database':
        return { kind: BackupKind.DATABASE, target: req.name, engine: req.engine };
      case 'config':
        return { kind: BackupKind.CONFIG, target: CONFIG_TARGET };
    }
  }

  /** Yedek kaydını oluşturur ve işi kuyruğa alır. `wait` true ise iş bitene kadar bekler. */
  async create(req: BackupRequest, trigger: BackupTrigger, actor: BackupActor, wait = false): Promise<Backup> {
    const record = await this.prisma.backup.create({ data: { ...(await this.recordData(req)), trigger, note: req.note || null } });
    const job = this.enqueue(() => this.execute(record.id, actor));
    if (wait) return job;
    void job.catch(() => undefined);
    return record;
  }

  private async runAgent(b: Backup) {
    const opts = { timeoutMs: AGENT_TIMEOUT };
    if (b.kind === BackupKind.DATABASE) return this.agent.call('backup.database.create', { id: b.id, engine: (b.engine ?? 'mysql') as DbEngineName, database: b.target }, opts);
    if (b.kind === BackupKind.CONFIG) return this.agent.call('backup.config.create', { id: b.id }, opts);
    if (NO_PANEL_SITE.has(b.siteKind ?? '')) return this.agent.call('backup.path.create', { id: b.id, path: b.sourcePath! }, opts);
    const site = await this.sites.load(b.siteKind as SiteKind, b.siteId!);
    return this.agent.call('backup.files.create', { id: b.id, name: site.hostname, rootPath: site.rootPath }, opts);
  }

  private async execute(id: string, actor: BackupActor): Promise<Backup> {
    const b = await this.prisma.backup.update({ where: { id }, data: { status: JobStatus.RUNNING } });
    try {
      const info = await this.runAgent(b);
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

  /**
   * Saklama: aynı hedefin manuel/otomatik yedeklerinden yalnızca son N tanesi tutulur.
   * Silme öncesi yedekler (PRE_DELETE) hiçbir zaman kendiliğinden silinmez.
   */
  private async prune(latest: Backup) {
    const { retention } = await this.settings.get('backup.general');
    const groups: Array<{ triggers: BackupTrigger[]; keep: number }> = [
      { triggers: [BackupTrigger.MANUAL, BackupTrigger.SCHEDULED], keep: retention },
      { triggers: [BackupTrigger.PRE_RESTORE], keep: PRE_RESTORE_KEEP },
    ];
    for (const g of groups) {
      if (!g.triggers.includes(latest.trigger)) continue;
      const old = await this.prisma.backup.findMany({
        where: { kind: latest.kind, target: latest.target, engine: latest.engine, trigger: { in: g.triggers }, status: JobStatus.SUCCEEDED },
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
    if (this.restoring) throw new AppError('CONFLICT', 'Geri yükleme sürerken yedek silinemez.');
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

  private async dbExists(engine: DbEngineName, name: string): Promise<{ exists: boolean; protected: boolean }> {
    const o = await this.agent.call('db.list', { engine }, { timeoutMs: 60_000 });
    const d = o.databases.find((x) => x.name === name);
    return { exists: !!d, protected: d?.protected ?? false };
  }

  /** Ön kontrol: arşiv bütünlüğü, hedefin durumu, boş alan. Hiçbir şeyi değiştirmez. */
  async check(id: string): Promise<RestoreCheck> {
    const b = await this.get(id);
    if (b.status !== JobStatus.SUCCEEDED || !b.sha256) throw new AppError('CONFLICT', 'Yalnızca tamamlanmış yedekler geri yüklenebilir.');
    const check = await this.agent.call('backup.inspect', { id: b.id, kind: agentKind(b.kind), sha256: b.sha256 }, { timeoutMs: AGENT_TIMEOUT });
    const r: RestoreCheck = { ok: false, check, targetExists: false, problems: [], notes: [] };
    if (!check.ok) r.problems.push(check.error ?? 'Yedek dosyası doğrulanamadı.');
    const target = await this.resolveTarget(b).catch((e: Error) => {
      r.problems.push(e.message);
      return null;
    });
    if (target) {
      r.targetExists = target.exists;
      r.notes.push(target.exists ? 'Hedefin şu anki hâli önce otomatik olarak yedeklenir; bu yedek alınamazsa geri yükleme yapılmaz.' : 'Hedef şu anda yok; yedekten yeniden oluşturulacak.');
      if (b.kind === BackupKind.DATABASE) r.notes.push('Veritabanı yedekteki hâline döner; yedekten sonra eklenen kayıtlar bu veritabanından kalkar.');
      if (b.siteKind === 'external') r.notes.push('Site panel dışında kurulu: uygulama servisi varsa geri yüklemeden sonra Servisler sayfasından yeniden başlatın.');
    }
    if (check.bytes > check.freeBytes) r.problems.push('Diskte yeterli boş alan yok.');
    r.ok = r.problems.length === 0;
    return r;
  }

  /** Geri yüklenecek hedefi doğrular ve şu anda var olup olmadığını söyler. */
  private async resolveTarget(b: Backup): Promise<{ exists: boolean; request: BackupRequest }> {
    if (b.kind === BackupKind.CONFIG) return { exists: true, request: { type: 'config' } };
    if (b.kind === BackupKind.DATABASE) {
      const engine = (b.engine ?? 'mysql') as DbEngineName;
      const d = await this.dbExists(engine, b.target);
      if (d.protected) throw new AppError('FORBIDDEN', `${b.target} sistem veya panel veritabanıdır; panelden geri yüklenemez.`);
      return { exists: d.exists, request: { type: 'database', engine, name: b.target } };
    }
    if (NO_PANEL_SITE.has(b.siteKind ?? '') && b.sourcePath) {
      const st = await this.agent.call('path.stat', { path: b.sourcePath });
      return { exists: st.exists, request: { type: 'path', path: b.sourcePath } };
    }
    if (!b.siteKind || !b.siteId) throw new AppError('CONFLICT', 'Bu yedeğin ait olduğu site bilinmiyor.');
    const site = await this.sites.load(b.siteKind as SiteKind, b.siteId).catch(() => null);
    if (!site || site.hostname !== b.target) throw new AppError('NOT_FOUND', `${b.target} sitesi artık panelde yok. Önce siteyi aynı adla yeniden ekleyin.`);
    return { exists: true, request: { type: 'site', siteKind: site.kind, siteId: site.id } };
  }

  /**
   * Geri yükleme arka planda yürür: önce hedefin mevcut hâli PRE_RESTORE olarak yedeklenir,
   * bu yedek başarısız olursa geri yükleme yapılmaz.
   */
  async restore(id: string, part: string | undefined, actor: BackupActor): Promise<Restore> {
    const b = await this.get(id);
    if (b.status !== JobStatus.SUCCEEDED || !b.sha256) throw new AppError('CONFLICT', 'Yalnızca tamamlanmış yedekler geri yüklenebilir.');
    if (b.kind === BackupKind.CONFIG && !part) throw new AppError('VALIDATION_ERROR', 'Geri yüklenecek yapılandırma bölümünü seçin.');
    return this.startRestore({ backupId: b.id, kind: b.kind, target: b.kind === BackupKind.CONFIG ? `${b.target}: ${part}` : b.target }, actor, async (rec) => {
      const { exists, request } = await this.resolveTarget(b);
      const pre = exists ? await this.preBackup(request, rec, actor) : null;
      const opts = { timeoutMs: AGENT_TIMEOUT };
      const base = { id: b.id, sha256: b.sha256! };
      if (request.type === 'config') {
        await this.agent.call('backup.config.restore', { ...base, part: part! }, opts);
      } else if (request.type === 'database') {
        await this.restoreDbOrRollback(request.engine, request.name, pre, () => this.agent.call('backup.database.restore', { ...base, engine: request.engine, database: request.name }, opts));
      } else if (request.type === 'path') {
        await this.agent.call('backup.path.restore', { ...base, path: request.path }, opts);
      } else if (request.type === 'site') {
        const site = await this.sites.load(request.siteKind, request.siteId);
        await this.agent.call('backup.files.restore', { ...base, name: site.hostname, rootPath: site.rootPath }, opts);
        if (site.website?.application) await this.agent.call('app.action', { name: site.hostname, action: 'restart' }).catch(() => undefined);
      }
      await this.prisma.backup.update({ where: { id: b.id }, data: { restoredAt: new Date() } });
      return pre ? 'Geri yüklendi. Önceki hâl “Geri yükleme öncesi” yedeği olarak saklandı.' : 'Geri yüklendi.';
    });
  }

  /** Sunucuda bulunan (panelin almadığı) bir SQL dökümünü seçilen veritabanına aktarır. */
  restoreFound(input: { path: string; engine: DbEngineName; database: string }, actor: BackupActor): Promise<Restore> {
    const { path, engine, database } = input;
    return this.startRestore({ kind: BackupKind.DATABASE, target: database, sourceFile: path }, actor, async (rec) => {
      const d = await this.dbExists(engine, database);
      if (!d.exists) throw new AppError('NOT_FOUND', `${database} veritabanı yok. Önce boş olarak oluşturun.`);
      if (d.protected) throw new AppError('FORBIDDEN', `${database} sistem veya panel veritabanıdır.`);
      const pre = await this.preBackup({ type: 'database', engine, name: database }, rec, actor);
      await this.restoreDbOrRollback(engine, database, pre, () => this.agent.call('backup.found.restore', { path, engine, database }, { timeoutMs: AGENT_TIMEOUT }));
      return 'Döküm içe aktarıldı. Veritabanının önceki hâli “Geri yükleme öncesi” yedeği olarak saklandı.';
    });
  }

  /** Sunucuda bulunan bir arşivi yeni bir klasöre açar; mevcut dosyalara dokunmaz. */
  extractFound(input: { path: string; to: string }, actor: BackupActor): Promise<Restore> {
    return this.startRestore({ kind: BackupKind.FILES, target: input.to.slice(0, 255), sourceFile: input.path }, actor, async () => {
      const c = await this.agent.call('backup.found.extract', input, { timeoutMs: AGENT_TIMEOUT });
      return `${c.entries} öğe ${input.to} klasörüne açıldı.`;
    });
  }

  private async restoreDbOrRollback(engine: DbEngineName, name: string, pre: Backup | null, fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err) {
      const message = (err as Error).message;
      if (!pre?.sha256) throw err;
      try {
        await this.agent.call('backup.database.restore', { id: pre.id, engine, database: name, sha256: pre.sha256 }, { timeoutMs: AGENT_TIMEOUT });
      } catch (e) {
        throw new AppError('AGENT_ERROR', `${message} — Önceki hâle otomatik dönülemedi: ${(e as Error).message}. “Geri yükleme öncesi” yedeği duruyor; elle geri yükleyin.`);
      }
      throw new AppError('AGENT_ERROR', `${message} — Veritabanı önceki hâline döndürüldü, veri kaybı yok.`);
    }
  }

  private async preBackup(req: BackupRequest, rec: Restore, actor: BackupActor): Promise<Backup> {
    const b = await this.prisma.backup.create({ data: { ...(await this.recordData(req)), trigger: BackupTrigger.PRE_RESTORE } });
    // Kuyruk içinde olduğumuz için ön yedeği doğrudan çalıştırıyoruz.
    const pre = await this.execute(b.id, actor);
    if (pre.status !== JobStatus.SUCCEEDED) throw new AppError('CONFLICT', `Geri yükleme öncesi güvenlik yedeği alınamadı, işlem yapılmadı: ${pre.error ?? ''}`);
    await this.prisma.restore.update({ where: { id: rec.id }, data: { preRestoreBackupId: pre.id } });
    return pre;
  }

  private async startRestore(data: { backupId?: string; kind: BackupKind; target: string; sourceFile?: string }, actor: BackupActor, fn: (rec: Restore) => Promise<string>): Promise<Restore> {
    if (this.restoring) throw new AppError('CONFLICT', 'Başka bir geri yükleme devam ediyor.');
    this.restoring = true;
    let rec: Restore;
    try {
      rec = await this.prisma.restore.create({ data: { ...data, username: actor.auth?.username ?? null } });
    } catch (err) {
      this.restoring = false;
      throw err;
    }
    const audit = (status: AuditStatus, message?: string) =>
      this.audit.record({
        action: 'backup.restore',
        status,
        userId: actor.auth?.userId,
        username: actor.auth?.username ?? 'sistem',
        ip: actor.ip,
        target: data.target,
        message,
        metadata: { restoreId: rec.id, backupId: data.backupId, sourceFile: data.sourceFile } as Prisma.InputJsonObject,
      });
    void this.enqueue(async () => {
      await this.prisma.restore.update({ where: { id: rec.id }, data: { status: JobStatus.RUNNING } });
      try {
        const message = await fn(rec);
        await this.prisma.restore.update({ where: { id: rec.id }, data: { status: JobStatus.SUCCEEDED, message, finishedAt: new Date() } });
        await audit(AuditStatus.SUCCESS);
      } catch (err) {
        const message = (err as Error).message.slice(0, 2000);
        await this.prisma.restore.update({ where: { id: rec.id }, data: { status: JobStatus.FAILED, message, finishedAt: new Date() } });
        await audit(AuditStatus.FAILURE, message);
      }
    })
      .catch((e: Error) => this.logger.error(`Geri yükleme kaydı güncellenemedi: ${e.message}`))
      .finally(() => {
        this.restoring = false;
      });
    return rec;
  }

  /** Otomatik yedek: ayarlanan saatte günde bir kez seçilen kapsamdaki her şey. */
  async scheduleTick(now = new Date()) {
    const cfg = await this.settings.get('backup.general');
    if (!cfg.scheduleEnabled || now.getHours() !== cfg.scheduleHour) return;
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const state = await this.settings.get('backup.state');
    if (state.lastScheduledDate === today) return;
    await this.settings.set('backup.state', { lastScheduledDate: today });
    const requests: BackupRequest[] = [];
    if (cfg.includeConfig) requests.push({ type: 'config' });
    if (cfg.includeSites) {
      const [domains, subs] = await Promise.all([this.prisma.domain.findMany({ select: { id: true } }), this.prisma.subdomain.findMany({ select: { id: true } })]);
      for (const d of domains) requests.push({ type: 'site', siteKind: 'domain', siteId: d.id });
      for (const s of subs) requests.push({ type: 'site', siteKind: 'subdomain', siteId: s.id });
    }
    if (cfg.includeExternal) {
      const seen = new Set<string>(); // aynı dizini paylaşan siteler bir kez yedeklenir
      for (const s of await this.externalSites()) {
        const src = externalSource(s);
        if (!s.enabled || !src || seen.has(src)) continue;
        seen.add(src);
        requests.push({ type: 'external', hostname: s.hostname });
      }
    }
    if (cfg.includeDatabases) for (const d of await this.listDatabases()) requests.push({ type: 'database', ...d });
    for (const r of requests) {
      await this.create(r, BackupTrigger.SCHEDULED, {}).catch((e: Error) => this.logger.warn(`Otomatik yedek kuyruğa alınamadı: ${e.message}`));
    }
    this.logger.log(`Otomatik yedekleme kuyruğa alındı (${requests.length}).`);
  }

  private async record(actor: BackupActor, action: string, status: AuditStatus, b: Backup, metadata?: Record<string, unknown>, message?: string) {
    const prefix = { DATABASE: 'db', CONFIG: 'config', FILES: 'site', FULL: 'site' }[b.kind];
    await this.audit.record({
      action,
      status,
      userId: actor.auth?.userId,
      username: actor.auth?.username ?? 'sistem',
      ip: actor.ip,
      target: `${prefix}:${b.target}`,
      metadata: { backupId: b.id, ...metadata } as never,
      message,
    });
  }
}
