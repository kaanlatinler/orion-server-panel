import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { AuditStatus, JobStatus, SiteStatus, WebsiteType } from '@prisma/client';
import { posix } from 'node:path';
import { AgentClient } from '../agent/agent.client';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { SitesService, type Actor } from '../hosting/sites.service';
import { PrismaService } from '../prisma/prisma.service';
import { parseCommandLines } from './command';
import { appStatusFrom, WebsitesService } from './websites.service';

const POLL_MS = 1500;
const MAX_LOG = 4 * 1024 * 1024;

/** Arka planda tamamlanan işlemler için audit kaydı kimliği (dağıtımı başlatan kullanıcı). */
function systemActor(userId: string | null): Actor {
  return { auth: { userId: userId ?? (undefined as unknown as string), username: 'deploy', sessionId: '', reauthAt: null, csrfToken: '' }, ip: '127.0.0.1' };
}

function stamp(msg: string) {
  return `[${new Date().toISOString().slice(11, 19)}] ${msg}\n`;
}

/**
 * Dağıtımlar: agent'ta arka plan işi (git + bağımlılıklar + derleme) olarak çalışır.
 * Bu servis çalışan işleri düzenli aralıklarla okuyup günlüğü veritabanına yazar;
 * iş bitince uygulama servisini ve Nginx'i yapılandırır.
 */
@Injectable()
export class DeploymentsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(DeploymentsService.name);
  private timer?: NodeJS.Timeout;
  private polling = false;
  private offsets = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly websites: WebsitesService,
    private readonly sites: SitesService,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.pollAll(), POLL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async list(websiteId: string) {
    await this.websites.loadFull(websiteId);
    const rows = await this.prisma.deployment.findMany({
      where: { websiteId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: { id: true, status: true, trigger: true, commit: true, commitMessage: true, error: true, startedAt: true, finishedAt: true, createdAt: true },
    });
    return rows;
  }

  async get(websiteId: string, id: string) {
    const d = await this.prisma.deployment.findFirst({ where: { id, websiteId } });
    if (!d) throw new AppError('NOT_FOUND', 'Dağıtım bulunamadı.');
    return d;
  }

  /** Yeni bir dağıtım başlatır. */
  async start(websiteId: string, trigger: string, actor: Actor) {
    const w = await this.websites.loadFull(websiteId);
    const site = await this.websites.siteOf(w);
    if (site.status === SiteStatus.DISABLED) throw new AppError('VALIDATION_ERROR', 'Site devre dışı; önce etkinleştirin.');
    const active = await this.prisma.deployment.findFirst({ where: { websiteId, status: { in: [JobStatus.QUEUED, JobStatus.RUNNING] } } });
    if (active) throw new AppError('CONFLICT', 'Bu site için zaten devam eden bir dağıtım var.');

    const isApp = !!w.application;
    const runtime = w.type === WebsiteType.PHP ? `php:${w.phpVersion}` : isApp ? w.application!.runtimeId : '';
    const g = w.gitSource;
    const dep = await this.prisma.deployment.create({
      data: { websiteId, status: JobStatus.RUNNING, trigger, startedAt: new Date(), userId: actor.auth.userId, log: stamp(`Dağıtım isteği: ${actor.auth.username}`) },
    });
    try {
      const { jobId } = await this.agent.call('site.deploy', {
        name: site.hostname,
        rootPath: site.rootPath,
        appDir: posix.join(site.rootPath, w.appDir),
        runtime,
        nodeRuntime: isApp ? '' : (w.nodeRuntime ?? ''),
        git: g ? { url: g.repoUrl, branch: g.branch, username: g.username ?? undefined, token: this.websites.readToken(g) } : null,
        install: { composer: w.installDeps && w.type === WebsiteType.PHP, npm: w.installDeps, pip: w.installDeps && w.type === WebsiteType.PYTHON },
        buildCommands: parseCommandLines(w.buildCommands),
        env: this.websites.readEnv(w),
        restartApp: false,
      });
      await this.prisma.deployment.update({ where: { id: dep.id }, data: { jobId } });
      this.offsets.set(dep.id, 0);
    } catch (err) {
      await this.finish(dep.id, JobStatus.FAILED, (err as Error).message);
      await this.audit.record({ action: 'website.deploy', status: AuditStatus.FAILURE, userId: actor.auth.userId, username: actor.auth.username, ip: actor.ip, target: site.hostname, message: (err as Error).message });
      throw err;
    }
    await this.audit.record({ action: 'website.deploy', status: AuditStatus.SUCCESS, userId: actor.auth.userId, username: actor.auth.username, ip: actor.ip, target: site.hostname, metadata: { deploymentId: dep.id, trigger } });
    return this.get(websiteId, dep.id);
  }

  async cancel(websiteId: string, id: string) {
    const d = await this.get(websiteId, id);
    if (d.status !== JobStatus.RUNNING || !d.jobId) throw new AppError('VALIDATION_ERROR', 'Bu dağıtım çalışmıyor.');
    await this.agent.call('job.cancel', { id: d.jobId });
    return { ok: true };
  }

  private async append(id: string, text: string) {
    if (!text) return;
    // MySQL CONCAT ile atomik ekleme; üst sınırı aşan günlük kesilir.
    await this.prisma.$executeRaw`UPDATE deployments SET log = IF(CHAR_LENGTH(COALESCE(log, '')) > ${MAX_LOG}, log, CONCAT(COALESCE(log, ''), ${text})) WHERE id = ${id}`;
  }

  private async finish(id: string, status: JobStatus, error?: string) {
    if (error) await this.append(id, stamp(`HATA: ${error}`));
    const d = await this.prisma.deployment.update({ where: { id }, data: { status, error: error ?? null, finishedAt: new Date() } });
    this.offsets.delete(id);
    await this.prisma.website.update({
      where: { id: d.websiteId },
      data: status === JobStatus.SUCCEEDED ? { lastDeployAt: new Date(), lastError: null } : { lastError: error ?? 'Dağıtım başarısız.' },
    });
  }

  async pollAll() {
    if (this.polling) return;
    this.polling = true;
    try {
      const running = await this.prisma.deployment.findMany({ where: { status: JobStatus.RUNNING, jobId: { not: null } }, select: { id: true } });
      for (const r of running) await this.pollOne(r.id).catch((e: Error) => this.logger.warn(`Dağıtım okunamadı (${r.id}): ${e.message}`));
    } catch (err) {
      this.logger.warn(`Dağıtımlar okunamadı: ${(err as Error).message}`);
    } finally {
      this.polling = false;
    }
  }

  private async pollOne(id: string) {
    const d = await this.prisma.deployment.findUnique({ where: { id }, include: { website: { include: { application: true, gitSource: true } } } });
    if (!d?.jobId) return;
    // API yeniden başlatıldıysa offset bilinmez: günlüğün tamamını tekrar yazmamak için iş günlüğünün sonundan devam edilir.
    let offset = this.offsets.get(id);
    let st;
    try {
      st = await this.agent.call('job.status', { id: d.jobId, offset: offset ?? -1 });
    } catch (err) {
      if (err instanceof AppError && err.code === 'AGENT_UNAVAILABLE') return;
      await this.finish(id, JobStatus.FAILED, `Dağıtım işi bulunamadı (agent yeniden başlatılmış olabilir): ${(err as Error).message}`);
      return;
    }
    if (offset === undefined) await this.append(id, stamp('Panel yeniden başlatıldı; günlük buradan devam ediyor.'));
    await this.append(id, st.log);
    offset = st.nextOffset;
    this.offsets.set(id, offset);
    if (st.state === 'running') return;
    if (st.state === 'failed') {
      await this.finish(id, JobStatus.FAILED, st.error ?? 'Dağıtım başarısız.');
      return;
    }
    // Başarılı: commit bilgisini kaydet, uygulamayı yapılandır ve başlat, Nginx'i uygula.
    const result = (st.result ?? {}) as { commit?: string; message?: string };
    if (result.commit) {
      await this.prisma.deployment.update({ where: { id }, data: { commit: result.commit, commitMessage: result.message?.slice(0, 500) ?? null } });
      if (d.website.gitSource) {
        await this.prisma.gitSource.update({ where: { id: d.website.gitSource.id }, data: { lastCommit: result.commit, lastCommitMessage: result.message?.slice(0, 500) ?? null } });
      }
    }
    try {
      const w = await this.websites.loadFull(d.websiteId);
      const site = await this.websites.siteOf(w);
      await this.sites.run(site, 'website.deploy.finalize', systemActor(d.userId), async () => {
        if (w.application) {
          await this.append(id, stamp(`Uygulama servisi yapılandırılıyor ve yeniden başlatılıyor (port ${w.application.port})`));
          await this.websites.applyApp(site, w, true);
          if (!w.application.configured) await this.prisma.application.update({ where: { id: w.application.id }, data: { configured: true } });
          w.application.configured = true;
          await new Promise((r) => setTimeout(r, 3000));
          const status = await this.agent.call('app.status', { name: site.hostname });
          const appStatus = appStatusFrom(status);
          await this.prisma.application.update({ where: { id: w.application.id }, data: { status: appStatus } });
          if (appStatus !== 'RUNNING') {
            const { log } = await this.agent.call('app.logs', { name: site.hostname, lines: 40 }).catch(() => ({ log: '' }));
            await this.append(id, stamp(`Uygulama çalışmıyor (${status.activeState}/${status.subState}). Son günlük satırları:`) + log);
            throw new AppError('AGENT_ERROR', 'Uygulama başlatıldıktan sonra çalışmıyor; başlatma komutunu ve günlükleri kontrol edin.');
          }
          await this.append(id, stamp('Uygulama çalışıyor.'));
        }
        await this.websites.applyNginx(site, w);
      });
      await this.append(id, stamp('Dağıtım tamamlandı.'));
      await this.finish(id, JobStatus.SUCCEEDED);
    } catch (err) {
      await this.finish(id, JobStatus.FAILED, (err as Error).message);
    }
  }
}
