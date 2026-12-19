import { Injectable } from '@nestjs/common';
import { AuditStatus } from '@prisma/client';
import { AgentClient } from '../agent/agent.client';
import type { DbGrantInfo } from '../agent/agent.types';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import type { AuthContext } from '../common/types';
import { PrismaService } from '../prisma/prisma.service';

export interface Actor {
  auth: AuthContext;
  ip: string;
}

const READ_ONLY = new Set(['SELECT', 'SHOW VIEW']);

/** MySQL yetki listesini panelin yetki düzeyine çevirir. */
export function levelOf(privs: string[]): 'ALL' | 'READ' | 'CUSTOM' {
  if (privs.length && privs.every((p) => READ_ONLY.has(p)) && privs.includes('SELECT')) return 'READ';
  if (privs.length >= 15 && ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'ALTER'].every((p) => privs.includes(p))) return 'ALL';
  return 'CUSTOM';
}

@Injectable()
export class DatabasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly agent: AgentClient,
    private readonly audit: AuditService,
  ) {}

  /** İşlemi çalıştırır ve audit loguna yazar. */
  async run<T>(action: string, target: string, actor: Actor, fn: () => Promise<T>, metadata?: Record<string, unknown>): Promise<T> {
    try {
      const r = await fn();
      await this.audit.record({ action, status: AuditStatus.SUCCESS, userId: actor.auth.userId, username: actor.auth.username, ip: actor.ip, target, metadata: metadata as never });
      return r;
    } catch (err) {
      await this.audit.record({ action, status: AuditStatus.FAILURE, userId: actor.auth.userId, username: actor.auth.username, ip: actor.ip, target, message: (err as Error).message, metadata: metadata as never });
      throw err;
    }
  }

  async overview() {
    const [o, dbs, users] = await Promise.all([
      this.agent.call('db.list', {}),
      this.prisma.managedDatabase.findMany(),
      this.prisma.databaseUser.findMany(),
    ]);
    const managedDb = new Set(dbs.map((d) => d.name));
    const managedUser = new Set(users.map((u) => `${u.username}@${u.host}`));
    const grantsFor = (pred: (g: DbGrantInfo) => boolean) => o.grants.filter(pred).map((g) => ({ user: g.user, host: g.host, database: g.database, level: levelOf(g.privileges), privileges: g.privileges }));
    return {
      version: o.version,
      databases: o.databases
        .filter((d) => d.name !== 'information_schema' && d.name !== 'performance_schema')
        .map((d) => ({
          ...d,
          managed: managedDb.has(d.name),
          createdAt: dbs.find((x) => x.name === d.name)?.createdAt ?? null,
          grants: grantsFor((g) => g.database === d.name),
        })),
      users: o.users
        .filter((u) => !u.user.startsWith('mysql.') && !u.user.startsWith('orion_tmp_'))
        .map((u) => ({ ...u, managed: managedUser.has(`${u.user}@${u.host}`), grants: grantsFor((g) => g.user === u.user && g.host === u.host) })),
    };
  }

  async requireManagedDb(name: string) {
    const d = await this.prisma.managedDatabase.findUnique({ where: { name } });
    if (!d) throw new AppError('FORBIDDEN', `${name} panel tarafından yönetilmiyor. Önce “Panele bağla” işlemini kullanın.`);
    return d;
  }

  async requireManagedUser(username: string, host: string) {
    const u = await this.prisma.databaseUser.findUnique({ where: { username } });
    if (!u || u.host !== host) throw new AppError('FORBIDDEN', `${username}@${host} panel tarafından yönetilmiyor.`);
    return u;
  }

  async createDatabase(input: { name: string; charset?: string; collation?: string; user?: { username: string; host: string; password: string } }, actor: Actor) {
    if (input.user) {
      const exists = await this.prisma.databaseUser.findUnique({ where: { username: input.user.username } });
      if (exists) throw new AppError('CONFLICT', `${input.user.username} kullanıcısı zaten var. Mevcut kullanıcıya yetki vermek için Kullanıcılar sekmesini kullanın.`);
    }
    return this.run('database.create', input.name, actor, async () => {
      await this.agent.call('db.create', { name: input.name, charset: input.charset, collation: input.collation });
      const db = await this.prisma.managedDatabase.create({ data: { name: input.name, charset: input.charset ?? 'utf8mb4', collation: input.collation ?? 'utf8mb4_unicode_ci' } });
      if (input.user) {
        const u = input.user;
        try {
          await this.agent.call('db.user.create', { user: u.username, host: u.host, password: u.password });
          const rec = await this.prisma.databaseUser.create({ data: { username: u.username, host: u.host } });
          await this.agent.call('db.grant', { user: u.username, host: u.host, database: input.name, level: 'ALL' });
          await this.prisma.databaseGrant.create({ data: { databaseId: db.id, userId: rec.id, privileges: 'ALL' } });
        } catch (err) {
          // Yarım kalan işlemi geri al: veritabanı boş, güvenle silinebilir.
          await this.agent.call('db.user.drop', { user: u.username, host: u.host }).catch(() => undefined);
          await this.prisma.databaseUser.deleteMany({ where: { username: u.username } });
          await this.agent.call('db.drop', { name: input.name }).catch(() => undefined);
          await this.prisma.managedDatabase.delete({ where: { id: db.id } }).catch(() => undefined);
          throw err;
        }
      }
      return db;
    }, { user: input.user?.username });
  }

  async adoptDatabase(name: string, actor: Actor) {
    const o = await this.agent.call('db.list', {});
    const d = o.databases.find((x) => x.name === name);
    if (!d) throw new AppError('NOT_FOUND', 'Veritabanı bulunamadı.');
    if (d.protected) throw new AppError('FORBIDDEN', `${name} sistem veya panel veritabanıdır.`);
    return this.run('database.adopt', name, actor, () => this.prisma.managedDatabase.upsert({ where: { name }, update: {}, create: { name } }));
  }

  async dropDatabase(name: string, actor: Actor) {
    const d = await this.requireManagedDb(name);
    return this.run('database.drop', name, actor, async () => {
      await this.agent.call('db.drop', { name });
      await this.prisma.managedDatabase.delete({ where: { id: d.id } });
      return { ok: true };
    });
  }

  async createUser(input: { username: string; host: string; password: string }, actor: Actor) {
    return this.run('database.user.create', `${input.username}@${input.host}`, actor, async () => {
      await this.agent.call('db.user.create', { user: input.username, host: input.host, password: input.password });
      return this.prisma.databaseUser.create({ data: { username: input.username, host: input.host } });
    });
  }

  async adoptUser(username: string, host: string, actor: Actor) {
    const o = await this.agent.call('db.list', {});
    const u = o.users.find((x) => x.user === username && x.host === host);
    if (!u) throw new AppError('NOT_FOUND', 'Kullanıcı bulunamadı.');
    if (u.protected) throw new AppError('FORBIDDEN', `${username} sistem veya panel kullanıcısıdır.`);
    return this.run('database.user.adopt', `${username}@${host}`, actor, () => this.prisma.databaseUser.upsert({ where: { username }, update: { host }, create: { username, host } }));
  }

  async dropUser(username: string, host: string, actor: Actor) {
    const u = await this.requireManagedUser(username, host);
    return this.run('database.user.drop', `${username}@${host}`, actor, async () => {
      await this.agent.call('db.user.drop', { user: username, host });
      await this.prisma.databaseUser.delete({ where: { id: u.id } });
      return { ok: true };
    });
  }

  async setPassword(username: string, host: string, password: string, actor: Actor) {
    await this.requireManagedUser(username, host);
    return this.run('database.user.password', `${username}@${host}`, actor, async () => {
      await this.agent.call('db.user.password', { user: username, host, password });
      return { ok: true };
    });
  }

  async grant(input: { username: string; host: string; database: string; level: 'ALL' | 'READ' }, actor: Actor) {
    const u = await this.requireManagedUser(input.username, input.host);
    const d = await this.requireManagedDb(input.database);
    return this.run('database.grant', `${input.username}@${input.host} → ${input.database}`, actor, async () => {
      await this.agent.call('db.grant', { user: input.username, host: input.host, database: input.database, level: input.level });
      await this.prisma.databaseGrant.upsert({
        where: { databaseId_userId: { databaseId: d.id, userId: u.id } },
        update: { privileges: input.level },
        create: { databaseId: d.id, userId: u.id, privileges: input.level },
      });
      return { ok: true };
    }, { level: input.level });
  }

  async revoke(input: { username: string; host: string; database: string }, actor: Actor) {
    const u = await this.requireManagedUser(input.username, input.host);
    const d = await this.requireManagedDb(input.database);
    return this.run('database.revoke', `${input.username}@${input.host} → ${input.database}`, actor, async () => {
      await this.agent.call('db.revoke', { user: input.username, host: input.host, database: input.database });
      await this.prisma.databaseGrant.deleteMany({ where: { databaseId: d.id, userId: u.id } });
      return { ok: true };
    });
  }
}
