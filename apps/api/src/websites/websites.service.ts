import { Injectable, Logger } from '@nestjs/common';
import { Application, AppStatus, GitSource, Prisma, SiteStatus, SourceType, Website, WebsiteType } from '@prisma/client';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { AgentClient } from '../agent/agent.client';
import type { AppStatusInfo, PhpSettings } from '../agent/agent.types';
import { AppError } from '../common/app-error';
import { CryptoService } from '../crypto/crypto.service';
import { relativeDocumentRoot, resolveDocumentRoot } from '../hosting/hostname';
import { displayHost } from '../hosting/present';
import { Actor, SiteKind, SiteRecord, SitesService } from '../hosting/sites.service';
import { PrismaService } from '../prisma/prisma.service';
import { parseCommand, parseCommandLines } from './command';
import type { EnvVars } from './env';

export const PORT_RANGE = { min: 3001, max: 3999 } as const;

export const DEFAULT_PHP_SETTINGS: PhpSettings = {
  memoryLimitMb: 256,
  uploadMaxMb: 64,
  maxExecutionTime: 60,
  maxChildren: 5,
  displayErrors: false,
};

export interface GitInput {
  url: string;
  branch: string;
  username?: string | null;
  /** undefined: değiştirme, null/boş: sil, metin: yeni token */
  token?: string | null;
}

export interface CreateWebsiteInput {
  siteKind: SiteKind;
  siteId: string;
  type: WebsiteType;
  source: SourceType;
  appDir?: string;
  documentRoot?: string;
  spa?: boolean;
  phpVersion?: string;
  phpSettings?: Partial<PhpSettings>;
  laravel?: boolean;
  nodeRuntime?: string | null;
  runtimeId?: string;
  startCommand?: string;
  installDeps?: boolean;
  buildCommands?: string;
  env?: EnvVars;
  git?: GitInput;
}

export type UpdateWebsiteInput = Partial<
  Pick<CreateWebsiteInput, 'appDir' | 'documentRoot' | 'spa' | 'phpVersion' | 'phpSettings' | 'laravel' | 'nodeRuntime' | 'runtimeId' | 'startCommand' | 'installDeps' | 'buildCommands'>
> & { git?: GitInput | null };

type FullWebsite = Website & { application: Application | null; gitSource: GitSource | null };

const SAFE_SEG = /^[A-Za-z0-9._-]{1,128}$/;
const RESERVED_DIRS = new Set(['logs', '.home', 'tmp', 'venv']);

/** Site köküne göre göreli, güvenli uygulama dizini. */
export function normalizeAppDir(input: string): string {
  const rel = input.trim().replace(/^\/+|\/+$/g, '');
  const segs = rel.split('/');
  if (!rel || segs.some((s) => !SAFE_SEG.test(s) || s === '.' || s === '..')) {
    throw new AppError('VALIDATION_ERROR', 'Uygulama dizini site kökü altında bir klasör olmalı (örn. public_html veya app).');
  }
  if (RESERVED_DIRS.has(segs[0]!)) throw new AppError('VALIDATION_ERROR', `Uygulama dizini ${segs[0]} olamaz.`);
  return segs.join('/');
}

const GIT_URL = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?\/[A-Za-z0-9._~%/+-]+$/;
const GIT_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export function validateGit(g: GitInput): GitInput {
  const url = g.url.trim();
  if (!GIT_URL.test(url) || url.includes('..')) {
    throw new AppError('VALIDATION_ERROR', 'Git adresi https://github.com/kullanici/depo.git biçiminde olmalı. Kullanıcı adı veya token adrese yazılmamalı.');
  }
  const branch = g.branch.trim();
  if (!GIT_BRANCH.test(branch) || branch.includes('..') || branch.endsWith('.lock') || branch.endsWith('/')) {
    throw new AppError('VALIDATION_ERROR', 'Geçersiz dal adı.');
  }
  if (g.username && !/^[A-Za-z0-9._-]{1,64}$/.test(g.username)) throw new AppError('VALIDATION_ERROR', 'Geçersiz Git kullanıcı adı.');
  if (g.token && (g.token.length > 512 || /[\s\x00]/.test(g.token))) throw new AppError('VALIDATION_ERROR', 'Geçersiz erişim token\'ı.');
  return { url, branch, username: g.username?.trim() || null, token: g.token };
}

@Injectable()
export class WebsitesService {
  private readonly logger = new Logger(WebsitesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly sites: SitesService,
    private readonly crypto: CryptoService,
  ) {}

  // ---------------------------------------------------------------- okuma

  private include = { application: true, gitSource: true, domain: { include: { certificate: true } }, subdomain: { include: { certificate: true } } } as const;

  async list() {
    const rows = await this.prisma.website.findMany({ include: this.include, orderBy: { createdAt: 'desc' } });
    return rows.map((w) => this.present(w));
  }

  /** Henüz web sitesi yapılandırılmamış alan adları ve alt alan adları. */
  async candidates() {
    const [domains, subs] = await Promise.all([
      this.prisma.domain.findMany({ where: { website: null }, orderBy: { name: 'asc' } }),
      this.prisma.subdomain.findMany({ where: { website: null }, orderBy: { fqdn: 'asc' } }),
    ]);
    return [
      ...domains.map((d) => ({ kind: 'domain' as const, id: d.id, hostname: d.name, displayName: displayHost(d.name), relativeDocumentRoot: relativeDocumentRoot(d.rootPath, d.documentRoot), status: d.status })),
      ...subs.map((s) => ({ kind: 'subdomain' as const, id: s.id, hostname: s.fqdn, displayName: displayHost(s.fqdn), relativeDocumentRoot: relativeDocumentRoot(s.rootPath, s.documentRoot), status: s.status })),
    ];
  }

  async get(id: string) {
    return this.present(await this.loadFull(id));
  }

  async loadFull(id: string) {
    const w = await this.prisma.website.findUnique({ where: { id }, include: this.include });
    if (!w) throw new AppError('NOT_FOUND', 'Web sitesi bulunamadı.');
    return w;
  }

  /** Web sitesinin bağlı olduğu site kaydı. */
  async siteOf(w: Pick<Website, 'domainId' | 'subdomainId'>): Promise<SiteRecord> {
    return w.domainId ? this.sites.load('domain', w.domainId) : this.sites.load('subdomain', w.subdomainId!);
  }

  present(w: Awaited<ReturnType<WebsitesService['loadFull']>>) {
    const siteRow = w.domain ?? w.subdomain!;
    const kind: SiteKind = w.domainId ? 'domain' : 'subdomain';
    return {
      id: w.id,
      hostname: w.hostname,
      displayName: displayHost(w.hostname),
      type: w.type,
      source: w.source,
      status: w.status,
      lastError: w.lastError,
      lastDeployAt: w.lastDeployAt,
      createdAt: w.createdAt,
      updatedAt: w.updatedAt,
      site: {
        kind,
        id: siteRow.id,
        status: siteRow.status,
        sslStatus: siteRow.sslStatus,
        rootPath: siteRow.rootPath,
        documentRoot: siteRow.documentRoot,
        relativeDocumentRoot: relativeDocumentRoot(siteRow.rootPath, siteRow.documentRoot),
        https: !!siteRow.certificate?.issuedAt,
      },
      appDir: w.appDir,
      appPath: posix.join(siteRow.rootPath, w.appDir),
      spa: w.spa,
      phpVersion: w.phpVersion,
      phpSettings: w.type === WebsiteType.PHP ? { ...DEFAULT_PHP_SETTINGS, ...((w.phpSettings ?? {}) as Partial<PhpSettings>) } : null,
      laravel: w.laravel,
      nodeRuntime: w.nodeRuntime,
      installDeps: w.installDeps,
      buildCommands: w.buildCommands ?? '',
      envCount: this.countEnv(w),
      application: w.application
        ? {
            runtimeId: w.application.runtimeId,
            port: w.application.port,
            startCommand: w.application.startCommand,
            serviceName: w.application.serviceName,
            configured: w.application.configured,
            status: w.application.status,
          }
        : null,
      git: w.gitSource
        ? {
            url: w.gitSource.repoUrl,
            branch: w.gitSource.branch,
            username: w.gitSource.username,
            hasToken: !!w.gitSource.tokenEncrypted,
            lastCommit: w.gitSource.lastCommit,
            lastCommitMessage: w.gitSource.lastCommitMessage,
          }
        : null,
    };
  }

  /** Liste ekranı için: çözülemeyen kayıt tüm listeyi bozmasın diye hata yerine null döner. */
  private countEnv(w: Pick<Website, 'envEncrypted'>): number | null {
    try {
      return Object.keys(this.readEnv(w)).length;
    } catch {
      return null;
    }
  }

  readEnv(w: Pick<Website, 'envEncrypted'>): EnvVars {
    if (!w.envEncrypted) return {};
    try {
      return JSON.parse(this.crypto.decrypt(w.envEncrypted)) as EnvVars;
    } catch {
      throw new AppError('INTERNAL_ERROR', 'Ortam değişkenleri çözülemedi (APP_SECRET değişmiş olabilir).');
    }
  }

  readToken(g: GitSource | null): string | undefined {
    if (!g?.tokenEncrypted) return undefined;
    return this.crypto.decrypt(g.tokenEncrypted);
  }

  // ---------------------------------------------------------------- yapılandırma

  /** Web sitesinin agent tarafındaki çalışma yapılandırmasını (PHP havuzu, uygulama servisi) uygular. */
  async configureRuntime(site: SiteRecord, w: FullWebsite, opts: { restartApp: boolean }) {
    if (w.type === WebsiteType.PHP) {
      await this.agent.call(
        'php.pool.apply',
        {
          name: site.hostname,
          rootPath: site.rootPath,
          version: w.phpVersion!,
          settings: { ...DEFAULT_PHP_SETTINGS, ...((w.phpSettings ?? {}) as Partial<PhpSettings>) },
          env: this.readEnv(w),
        },
        { timeoutMs: 90_000 },
      );
    }
    if (w.application?.configured) {
      await this.applyApp(site, w, opts.restartApp);
    }
  }

  async applyApp(site: SiteRecord, w: FullWebsite, restart: boolean) {
    const app = w.application!;
    await this.agent.call(
      'app.apply',
      {
        name: site.hostname,
        rootPath: site.rootPath,
        appDir: posix.join(site.rootPath, w.appDir),
        runtime: app.runtimeId,
        command: parseCommand(app.startCommand, 'Başlatma komutu'),
        port: app.port,
        env: this.readEnv(w),
        restart,
      },
      { timeoutMs: 90_000 },
    );
  }

  /** Nginx yapılandırmasını web sitesinin güncel durumuna göre yeniden uygular. */
  async applyNginx(site: SiteRecord, w: FullWebsite | null, documentRoot?: string) {
    const merged: SiteRecord = { ...site, website: w };
    await this.sites.apply(merged, { enabled: site.status !== SiteStatus.DISABLED, ...(documentRoot ? { documentRoot } : {}) }, documentRoot ? { documentRoot } : {});
  }

  private async allocatePort(): Promise<number> {
    const used = new Set((await this.prisma.application.findMany({ select: { port: true } })).map((a) => a.port));
    for (let p = PORT_RANGE.min; p <= PORT_RANGE.max; p++) {
      if (used.has(p)) continue;
      const { free } = await this.agent.call('port.check', { port: p });
      if (free) return p;
    }
    throw new AppError('CONFLICT', `${PORT_RANGE.min}-${PORT_RANGE.max} aralığında boş port kalmadı.`);
  }

  private async validateRuntime(type: WebsiteType, runtimeId: string | undefined | null, phpVersion?: string | null) {
    if (type === WebsiteType.PHP) {
      const versions = await this.agent.call('php.versions', {});
      if (!phpVersion || !versions.some((v) => v.version === phpVersion)) {
        throw new AppError('VALIDATION_ERROR', `PHP ${phpVersion ?? ''} sunucuda kurulu değil. Kurulu sürümler: ${versions.map((v) => v.version).join(', ') || 'yok'}. Kurmak için: sudo apt install php${phpVersion ?? '8.3'}-fpm`);
      }
    }
    if (runtimeId) {
      const runtimes = await this.agent.call('runtime.list', {});
      const rt = runtimes.find((r) => r.id === runtimeId);
      if (!rt) throw new AppError('VALIDATION_ERROR', `Çalışma ortamı bulunamadı: ${runtimeId}. Uygulamalar sayfasından Node.js sürümü kurabilirsiniz.`);
      if (type === WebsiteType.NODE && rt.kind !== 'node') throw new AppError('VALIDATION_ERROR', 'Node.js uygulaması için bir Node.js sürümü seçin.');
      if (type === WebsiteType.PYTHON && rt.kind !== 'python') throw new AppError('VALIDATION_ERROR', 'Python uygulaması için bir Python sürümü seçin.');
      if ((type === WebsiteType.STATIC || type === WebsiteType.PHP) && rt.kind !== 'node') throw new AppError('VALIDATION_ERROR', 'Derleme için yalnızca Node.js seçilebilir.');
    }
  }

  // ---------------------------------------------------------------- oluşturma

  async create(input: CreateWebsiteInput, actor: Actor) {
    const site = await this.sites.load(input.siteKind, input.siteId);
    if (site.website) throw new AppError('CONFLICT', `${displayHost(site.hostname)} için zaten bir web sitesi yapılandırılmış.`);
    if (site.status === SiteStatus.DISABLED) throw new AppError('VALIDATION_ERROR', 'Devre dışı bir siteye web sitesi yayınlanamaz; önce siteyi etkinleştirin.');

    const isApp = input.type === WebsiteType.NODE || input.type === WebsiteType.PYTHON;
    const appDir = normalizeAppDir(input.appDir ?? (isApp ? 'app' : relativeDocumentRoot(site.rootPath, site.documentRoot) === '.' ? 'public_html' : relativeDocumentRoot(site.rootPath, site.documentRoot)));
    const phpVersion = input.type === WebsiteType.PHP ? input.phpVersion : null;
    const runtimeId = isApp ? input.runtimeId : input.nodeRuntime || null;
    if (isApp && !input.runtimeId) throw new AppError('VALIDATION_ERROR', 'Çalışma ortamı (Node.js/Python sürümü) seçin.');
    if (isApp) parseCommand(input.startCommand ?? '', 'Başlatma komutu');
    parseCommandLines(input.buildCommands);
    if (input.source === SourceType.GIT && !input.git) throw new AppError('VALIDATION_ERROR', 'Git deposu bilgilerini girin.');
    const git = input.git ? validateGit(input.git) : null;
    await this.validateRuntime(input.type, runtimeId, phpVersion);

    let documentRoot: string | undefined;
    if (!isApp) {
      const rel = input.documentRoot ?? (input.type === WebsiteType.PHP && input.laravel ? `${appDir}/public` : appDir);
      documentRoot = resolveDocumentRoot(site.rootPath, rel);
      if (!(documentRoot + '/').startsWith(posix.join(site.rootPath, appDir) + '/')) {
        throw new AppError('VALIDATION_ERROR', 'Document root uygulama dizininin içinde olmalı.');
      }
    }

    return this.sites.run(site, 'website.create', actor, async () => {
      const port = isApp ? await this.allocatePort() : null;
      const created = await this.prisma.website.create({
        data: {
          hostname: site.hostname,
          ...(site.kind === 'domain' ? { domainId: site.id } : { subdomainId: site.id }),
          type: input.type,
          source: input.source,
          appDir,
          spa: input.type === WebsiteType.STATIC && !!input.spa,
          phpVersion,
          phpSettings: input.type === WebsiteType.PHP ? ({ ...DEFAULT_PHP_SETTINGS, ...(input.phpSettings ?? {}) } as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
          laravel: input.type === WebsiteType.PHP && !!input.laravel,
          nodeRuntime: isApp ? null : runtimeId,
          installDeps: input.installDeps ?? true,
          buildCommands: input.buildCommands?.trim() || null,
          envEncrypted: input.env && Object.keys(input.env).length ? this.crypto.encrypt(JSON.stringify(input.env)) : null,
          status: SiteStatus.PROVISIONING,
          application: isApp
            ? {
                create: {
                  runtime: input.type,
                  runtimeId: input.runtimeId!,
                  port: port!,
                  startCommand: input.startCommand!.trim(),
                  serviceName: unitName(site.hostname),
                },
              }
            : undefined,
          gitSource: git
            ? { create: { repoUrl: git.url, branch: git.branch, username: git.username ?? null, tokenEncrypted: git.token ? this.crypto.encrypt(git.token) : null } }
            : undefined,
        },
        include: { application: true, gitSource: true },
      });
      try {
        await this.configureRuntime(site, created, { restartApp: false });
        await this.applyNginx(site, created, documentRoot);
      } catch (err) {
        // Geri al: sistem önceki (static) durumuna döner, kayıt silinir.
        this.logger.warn(`Web sitesi oluşturulamadı, geri alınıyor (${site.hostname}): ${(err as Error).message}`);
        await this.sites.teardownWebsite({ ...site, website: created }).catch(() => undefined);
        await this.prisma.website.delete({ where: { id: created.id } }).catch(() => undefined);
        await this.applyNginx(site, null).catch(() => undefined);
        throw err;
      }
      await this.prisma.website.update({ where: { id: created.id }, data: { status: SiteStatus.ACTIVE, lastError: null } });
      return created.id;
    }, { type: input.type, source: input.source });
  }

  // ---------------------------------------------------------------- güncelleme

  async update(id: string, input: UpdateWebsiteInput, actor: Actor) {
    const w = await this.loadFull(id);
    const site = await this.siteOf(w);
    const isApp = !!w.application;
    const data: Prisma.WebsiteUpdateInput = {};
    const next: FullWebsite = { ...w, application: w.application ? { ...w.application } : null, gitSource: w.gitSource ? { ...w.gitSource } : null };

    if (input.appDir !== undefined) next.appDir = data.appDir = normalizeAppDir(input.appDir);
    if (input.spa !== undefined && w.type === WebsiteType.STATIC) next.spa = data.spa = input.spa;
    if (input.laravel !== undefined && w.type === WebsiteType.PHP) next.laravel = data.laravel = input.laravel;
    if (input.installDeps !== undefined) next.installDeps = data.installDeps = input.installDeps;
    if (input.buildCommands !== undefined) {
      parseCommandLines(input.buildCommands);
      next.buildCommands = data.buildCommands = input.buildCommands.trim() || null;
    }
    if (input.phpVersion !== undefined && w.type === WebsiteType.PHP) {
      await this.validateRuntime(w.type, null, input.phpVersion);
      next.phpVersion = data.phpVersion = input.phpVersion;
    }
    if (input.phpSettings !== undefined && w.type === WebsiteType.PHP) {
      const merged = { ...DEFAULT_PHP_SETTINGS, ...((w.phpSettings ?? {}) as Partial<PhpSettings>), ...input.phpSettings };
      next.phpSettings = merged as unknown as Prisma.JsonValue;
      data.phpSettings = merged as unknown as Prisma.InputJsonValue;
    }
    if (input.nodeRuntime !== undefined && !isApp) {
      if (input.nodeRuntime) await this.validateRuntime(w.type, input.nodeRuntime);
      next.nodeRuntime = data.nodeRuntime = input.nodeRuntime || null;
    }
    const appData: Prisma.ApplicationUpdateInput = {};
    if (isApp && input.runtimeId !== undefined) {
      await this.validateRuntime(w.type, input.runtimeId);
      next.application!.runtimeId = appData.runtimeId = input.runtimeId!;
    }
    if (isApp && input.startCommand !== undefined) {
      parseCommand(input.startCommand, 'Başlatma komutu');
      next.application!.startCommand = appData.startCommand = input.startCommand.trim();
    }
    let gitData: Prisma.GitSourceUpdateWithoutWebsiteInput | undefined;
    if (input.git === null) {
      if (w.gitSource) data.gitSource = { delete: true };
      next.gitSource = null;
      next.source = data.source = SourceType.UPLOAD;
    } else if (input.git) {
      const g = validateGit(input.git);
      const tokenEncrypted = g.token === undefined ? undefined : g.token ? this.crypto.encrypt(g.token) : null;
      if (w.gitSource) {
        gitData = { repoUrl: g.url, branch: g.branch, username: g.username ?? null, ...(tokenEncrypted !== undefined ? { tokenEncrypted } : {}) };
        data.gitSource = { update: gitData };
      } else {
        data.gitSource = { create: { repoUrl: g.url, branch: g.branch, username: g.username ?? null, tokenEncrypted: tokenEncrypted ?? null } };
      }
      next.source = data.source = SourceType.GIT;
    }

    let documentRoot: string | undefined;
    if (!isApp && (input.documentRoot !== undefined || input.appDir !== undefined || input.laravel !== undefined)) {
      const current = relativeDocumentRoot(site.rootPath, site.documentRoot);
      const rel = input.documentRoot ?? (input.laravel ? `${next.appDir}/public` : input.laravel === false && current.endsWith('/public') ? next.appDir : current);
      documentRoot = resolveDocumentRoot(site.rootPath, rel);
      if (!(documentRoot + '/').startsWith(posix.join(site.rootPath, next.appDir) + '/')) {
        throw new AppError('VALIDATION_ERROR', 'Document root uygulama dizininin içinde olmalı.');
      }
    }

    await this.sites.run(site, 'website.update', actor, async () => {
      await this.configureRuntime(site, next, { restartApp: true });
      await this.applyNginx(site, next, documentRoot);
      await this.prisma.website.update({
        where: { id },
        data: { ...data, ...(Object.keys(appData).length ? { application: { update: appData } } : {}), lastError: null },
      });
    }, { changes: Object.keys(input) });
    return this.get(id);
  }

  async setEnv(id: string, env: EnvVars, actor: Actor) {
    const w = await this.loadFull(id);
    const site = await this.siteOf(w);
    const envEncrypted = Object.keys(env).length ? this.crypto.encrypt(JSON.stringify(env)) : null;
    const next = { ...w, envEncrypted };
    await this.sites.run(site, 'website.env.update', actor, async () => {
      await this.configureRuntime(site, next, { restartApp: true });
      await this.prisma.website.update({ where: { id }, data: { envEncrypted } });
    }, { keys: Object.keys(env) });
    return { ok: true, count: Object.keys(env).length };
  }

  async getEnv(id: string) {
    const w = await this.loadFull(id);
    return { env: this.readEnv(w) };
  }

  // ---------------------------------------------------------------- silme

  /** Web sitesi yapılandırmasını kaldırır; site static olarak yayında kalır, dosyalar silinmez. */
  async remove(id: string, actor: Actor) {
    const w = await this.loadFull(id);
    const site = await this.siteOf(w);
    const running = await this.prisma.deployment.count({ where: { websiteId: id, status: { in: ['QUEUED', 'RUNNING'] } } });
    if (running) throw new AppError('CONFLICT', 'Devam eden bir dağıtım var; bitmesini bekleyin.');
    await this.sites.run(site, 'website.delete', actor, async () => {
      await this.sites.teardownWebsite(site);
      await this.applyNginx(site, null);
      await this.prisma.website.delete({ where: { id } });
    });
    return { ok: true };
  }

  // ---------------------------------------------------------------- uygulama

  async appAction(id: string, action: 'start' | 'stop' | 'restart', actor: Actor) {
    const w = await this.loadFull(id);
    if (!w.application) throw new AppError('VALIDATION_ERROR', 'Bu web sitesinin çalışan bir uygulaması yok.');
    if (!w.application.configured) throw new AppError('VALIDATION_ERROR', 'Uygulama henüz dağıtılmadı. Önce “Dağıt” işlemini çalıştırın.');
    const site = await this.siteOf(w);
    await this.sites.run(site, `app.${action}`, actor, () => this.agent.call('app.action', { name: site.hostname, action }, { timeoutMs: 60_000 }));
    return this.appStatus(id);
  }

  async appStatus(id: string) {
    const w = await this.loadFull(id);
    if (!w.application) throw new AppError('VALIDATION_ERROR', 'Bu web sitesinin çalışan bir uygulaması yok.');
    const st = await this.agent.call('app.status', { name: w.hostname });
    const status = appStatusFrom(st);
    if (status !== w.application.status) await this.prisma.application.update({ where: { id: w.application.id }, data: { status } });
    return { ...st, status, port: w.application.port };
  }

  async appLogs(id: string, lines: number) {
    const w = await this.loadFull(id);
    if (!w.application) throw new AppError('VALIDATION_ERROR', 'Bu web sitesinin çalışan bir uygulaması yok.');
    return this.agent.call('app.logs', { name: w.hostname, lines }, { timeoutMs: 30_000 });
  }

  async applications() {
    const rows = await this.prisma.website.findMany({ where: { application: { isNot: null } }, include: { application: true }, orderBy: { hostname: 'asc' } });
    return Promise.all(
      rows.map(async (w) => {
        let live: (AppStatusInfo & { status: AppStatus }) | null = null;
        let error: string | null = null;
        if (w.application!.configured) {
          try {
            const st = await this.agent.call('app.status', { name: w.hostname });
            live = { ...st, status: appStatusFrom(st) };
            if (live.status !== w.application!.status) await this.prisma.application.update({ where: { id: w.application!.id }, data: { status: live.status } });
          } catch (err) {
            error = (err as Error).message;
          }
        }
        return {
          websiteId: w.id,
          hostname: w.hostname,
          displayName: displayHost(w.hostname),
          type: w.type,
          runtimeId: w.application!.runtimeId,
          port: w.application!.port,
          startCommand: w.application!.startCommand,
          serviceName: w.application!.serviceName,
          configured: w.application!.configured,
          status: live?.status ?? (w.application!.configured ? AppStatus.UNKNOWN : AppStatus.STOPPED),
          live,
          error,
        };
      }),
    );
  }
}

export function appStatusFrom(st: AppStatusInfo): AppStatus {
  if (!st.exists) return AppStatus.STOPPED;
  if (st.activeState === 'active') return AppStatus.RUNNING;
  if (st.activeState === 'failed' || st.activeState === 'activating') return st.activeState === 'failed' ? AppStatus.CRASHED : AppStatus.RUNNING;
  if (st.activeState === 'inactive') return AppStatus.STOPPED;
  return AppStatus.UNKNOWN;
}

/** Agent'taki UnitName ile aynı kural. */
export function unitName(hostname: string): string {
  let s = hostname.replace(/\./g, '-');
  if (s.length > 48) {
    const hash = createHash('sha256').update(hostname).digest('hex').slice(0, 7);
    s = `${s.slice(0, 40)}-${hash}`;
  }
  return `orion-app-${s}`;
}
