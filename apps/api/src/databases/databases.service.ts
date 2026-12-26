import { Injectable, Logger } from '@nestjs/common';
import { BackupTrigger, JobStatus } from '@prisma/client';
import { AgentClient } from '../agent/agent.client';
import type { DbEngine, DbEngineName, DbGrantInfo } from '../agent/agent.types';
import { AuditService } from '../audit/audit.service';
import { BackupsService } from '../backups/backups.service';
import { AppError } from '../common/app-error';
import type { Actor } from '../common/types';
import { PrismaService } from '../prisma/prisma.service';

const READ_ONLY = new Set(['SELECT', 'SHOW VIEW']);

/** MySQL yetki listesini panelin yetki düzeyine çevirir. */
export function levelOf(privs: string[]): 'ALL' | 'READ' | 'CUSTOM' {
  if (privs.length && privs.every((p) => READ_ONLY.has(p)) && privs.includes('SELECT')) return 'READ';
  if (privs.length >= 15 && ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER'].every((p) => privs.includes(p))) return 'ALL';
  return 'CUSTOM';
}

/** PostgreSQL'de veritabanı düzeyi yetkiler: CREATE varsa tam, yalnızca CONNECT varsa salt okuma olarak verilmiştir. */
export function pgLevelOf(privs: string[]): 'ALL' | 'READ' | 'CUSTOM' {
  if (privs.includes('CREATE')) return 'ALL';
  return privs.includes('CONNECT') && !privs.includes('TEMPORARY') ? 'READ' : 'CUSTOM';
}

const label = (engine: DbEngineName, name: string) => (engine === 'postgres' ? `postgres:${name}` : name);

/**
 * Veritabanı yönetimi. Liste her zaman veritabanı sunucusundan okunur; panelden önce oluşturulmuş
 * veritabanları ve kullanıcılar da doğrudan yönetilir. Sistem ve panel veritabanlarını agent korur.
 */
@Injectable()
export class DatabasesService {
  private readonly logger = new Logger(DatabasesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
    private readonly backups: BackupsService,
  ) {}

  run<T>(action: string, target: string, actor: Actor, fn: () => Promise<T>, metadata?: Record<string, unknown>): Promise<T> {
    return this.audit.run(action, target, actor, fn, metadata);
  }

  engines(): Promise<DbEngine[]> {
    return this.agent.call('db.engines', {});
  }

  async overview(engine: DbEngineName) {
    const [o, dbs] = await Promise.all([
      this.agent.call('db.list', { engine }, { timeoutMs: 60_000 }),
      engine === 'mysql' ? this.prisma.managedDatabase.findMany() : Promise.resolve([]),
    ]);
    const level = engine === 'postgres' ? pgLevelOf : levelOf;
    const grantsFor = (pred: (g: DbGrantInfo) => boolean) =>
      o.grants.filter(pred).map((g) => ({ user: g.user, host: g.host ?? '', database: g.database, level: level(g.privileges), privileges: g.privileges }));
    return {
      engine,
      flavor: o.flavor,
      version: o.version,
      port: o.port,
      socket: o.socket,
      listen: o.listen,
      databases: o.databases
        .filter((d) => d.name !== 'information_schema' && d.name !== 'performance_schema')
        .map((d) => ({
          ...d,
          createdAt: dbs.find((x) => x.name === d.name)?.createdAt ?? null,
          // "*": tüm veritabanlarında geçerli genel yetki
          grants: grantsFor((g) => g.database === d.name || (g.database === '*' && !o.users.find((u) => u.user === g.user && u.host === g.host)?.superuser)),
        })),
      users: o.users
        .filter((u) => !u.user.startsWith('mysql.') && u.user !== 'mariadb.sys' && !u.user.startsWith('orion_tmp_'))
        .map((u) => ({ ...u, grants: grantsFor((g) => g.user === u.user && (g.host ?? '') === u.host) })),
    };
  }

  async createDatabase(
    input: { engine: DbEngineName; name: string; charset?: string; collation?: string; owner?: string; user?: { username: string; host: string; password: string } },
    actor: Actor,
  ) {
    const { engine, name, user } = input;
    return this.run('database.create', label(engine, name), actor, async () => {
      if (user) {
        const o = await this.agent.call('db.list', { engine }, { timeoutMs: 60_000 });
        if (o.users.some((u) => u.user === user.username && (engine === 'postgres' || u.host === user.host))) {
          throw new AppError('CONFLICT', `${user.username} kullanıcısı zaten var. Veritabanını kullanıcısız oluşturup Kullanıcılar sekmesinden yetki verin.`);
        }
      }
      const drop: Array<() => Promise<unknown>> = [];
      try {
        if (engine === 'postgres') {
          // PostgreSQL'de yeni kullanıcı veritabanının sahibi olur; böylece tablo oluşturabilir.
          if (user) {
            await this.agent.call('db.user.create', { engine, user: user.username, host: '', password: user.password });
            drop.push(() => this.agent.call('db.user.drop', { engine, user: user.username, host: '' }));
          }
          await this.agent.call('db.create', { engine, name, owner: user?.username ?? input.owner });
        } else {
          await this.agent.call('db.create', { engine, name, charset: input.charset, collation: input.collation });
          if (user) {
            drop.push(() => this.agent.call('db.drop', { engine, name })); // az önce oluşturuldu, boş
            await this.agent.call('db.user.create', { engine, user: user.username, host: user.host, password: user.password });
            drop.push(() => this.agent.call('db.user.drop', { engine, user: user.username, host: user.host }));
            await this.agent.call('db.grant', { engine, user: user.username, host: user.host, database: name, level: 'ALL' });
          }
        }
      } catch (err) {
        for (const undo of drop.reverse()) await undo().catch((e: Error) => this.logger.warn(`Yarım kalan işlem geri alınamadı: ${e.message}`));
        throw err;
      }
      if (engine === 'mysql') {
        await this.prisma.managedDatabase
          .upsert({ where: { name }, update: {}, create: { name, charset: input.charset ?? 'utf8mb4', collation: input.collation ?? 'utf8mb4_unicode_ci' } })
          .catch((e: Error) => this.logger.warn(e.message));
      }
      return { ok: true };
    }, { user: user?.username });
  }

  alter(input: { engine: DbEngineName; name: string; charset?: string; collation?: string; owner?: string; newName?: string }, actor: Actor) {
    const { engine, name, ...changes } = input;
    return this.run('database.alter', label(engine, name), actor, () => this.agent.call('db.alter', input, { timeoutMs: 120_000 }), changes);
  }

  /** Veritabanını siler. Önce tam yedeği alınır; yedek alınamazsa silinmez. */
  async dropDatabase(engine: DbEngineName, name: string, actor: Actor) {
    const o = await this.agent.call('db.list', { engine }, { timeoutMs: 60_000 });
    const d = o.databases.find((x) => x.name === name);
    if (!d) throw new AppError('NOT_FOUND', 'Veritabanı bulunamadı.');
    if (d.protected) throw new AppError('FORBIDDEN', `${name} sistem veya panel veritabanıdır; silinemez.`);
    return this.run('database.drop', label(engine, name), actor, async () => {
      const b = await this.backups.create({ type: 'database', engine, name, note: 'Silinmeden önceki son hâli' }, BackupTrigger.PRE_DELETE, actor, true);
      if (b.status !== JobStatus.SUCCEEDED) {
        throw new AppError('AGENT_ERROR', `Veritabanı silinmedi: silmeden önceki güvenlik yedeği alınamadı. ${b.error ?? ''}`.trim());
      }
      await this.agent.call('db.drop', { engine, name }, { timeoutMs: 120_000 });
      if (engine === 'mysql') await this.prisma.managedDatabase.deleteMany({ where: { name } });
      return { ok: true, backupId: b.id };
    });
  }

  createUser(engine: DbEngineName, u: { username: string; host: string; password: string }, actor: Actor) {
    return this.run('database.user.create', label(engine, `${u.username}@${u.host}`), actor, () =>
      this.agent.call('db.user.create', { engine, user: u.username, host: u.host, password: u.password }),
    );
  }

  dropUser(engine: DbEngineName, user: string, host: string, actor: Actor) {
    return this.run('database.user.drop', label(engine, `${user}@${host}`), actor, () => this.agent.call('db.user.drop', { engine, user, host }));
  }

  setPassword(engine: DbEngineName, user: string, host: string, password: string, actor: Actor) {
    return this.run('database.user.password', label(engine, `${user}@${host}`), actor, () => this.agent.call('db.user.password', { engine, user, host, password }));
  }

  grant(engine: DbEngineName, i: { username: string; host: string; database: string; level: 'ALL' | 'READ' }, actor: Actor) {
    return this.run('database.grant', label(engine, `${i.username}@${i.host} → ${i.database}`), actor, () => this.agent.call('db.grant', { engine, user: i.username, host: i.host, database: i.database, level: i.level }), { level: i.level });
  }

  revoke(engine: DbEngineName, i: { username: string; host: string; database: string }, actor: Actor) {
    return this.run('database.revoke', label(engine, `${i.username}@${i.host} → ${i.database}`), actor, () => this.agent.call('db.revoke', { engine, user: i.username, host: i.host, database: i.database }));
  }
}
