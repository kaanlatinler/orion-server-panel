/**
 * Faz 5 güvenlik testleri (gerçek MySQL gerekir): kimlik doğrulama zorunluluğu, CSRF,
 * girdi doğrulama (yol, servis, veritabanı, yedek kimliği, log cursor), yeniden doğrulama,
 * hesap kilitleme ve hız sınırı. Agent sahte nesneyle değiştirilir; testler zararlı
 * girdilerin agent'a hiç ulaşmadığını da doğrular.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AgentClient } from '../src/agent/agent.client';
import { AppModule } from '../src/app.module';
import { PasswordService } from '../src/auth/password.service';
import { configureApp } from '../src/bootstrap';
import { APP_CONFIG, AppConfig } from '../src/config/config';
import { PrismaService } from '../src/prisma/prisma.service';

const dbUrl = process.env.E2E_DATABASE_URL;
const describeDb = dbUrl ? describe : describe.skip;

describeDb('Güvenlik testleri (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const stamp = Date.now();
  const username = `sec_${stamp}`;
  const lockUser = `seclock_${stamp}`;
  const password = 'GuvenlikTesti123';
  const agent = { call: jest.fn(), openBackup: jest.fn() };
  let domainId = '';

  beforeAll(async () => {
    process.env.DATABASE_URL = dbUrl;
    process.env.APP_SECRET = 'c'.repeat(64);
    process.env.AGENT_TOKEN = 't'.repeat(32);
    process.env.AGENT_URL = 'http://127.0.0.1:1';
    process.env.NODE_ENV = 'test';
    const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(AgentClient).useValue(agent).compile();
    app = mod.createNestApplication();
    configureApp(app, app.get<AppConfig>(APP_CONFIG));
    await app.init();
    prisma = app.get(PrismaService);
    const hash = await new PasswordService().hash(password);
    await prisma.user.create({ data: { username, passwordHash: hash } });
    await prisma.user.create({ data: { username: lockUser, passwordHash: hash } });
    const d = await prisma.domain.create({
      data: { name: `sec${stamp}.example.com`, rootPath: `/var/www/sec${stamp}.example.com`, documentRoot: 'public_html' },
    });
    domainId = d.id;
  });

  afterAll(async () => {
    await prisma?.domain.deleteMany({ where: { id: domainId } });
    await prisma?.user.deleteMany({ where: { username: { in: [username, lockUser] } } });
    await prisma?.auditLog.deleteMany({ where: { username: { in: [username, lockUser] } } });
    await app?.close();
  });

  beforeEach(() => {
    agent.call.mockReset();
    agent.openBackup.mockReset();
  });

  const http = () => request(app.getHttpServer());
  let session: { cookies: string[]; csrf: string } | null = null;
  async function login() {
    if (session) return session;
    const res = await http().post('/api/v1/auth/login').set('x-orion-client', 'web').send({ username, password }).expect(200);
    const cookies = res.headers['set-cookie'] as unknown as string[];
    session = { cookies, csrf: /orion_csrf=([^;]+)/.exec(cookies.join(';'))?.[1] ?? '' };
    return session;
  }
  async function authed(method: 'get' | 'post' | 'put' | 'delete', path: string, body?: unknown) {
    const { cookies, csrf } = await login();
    const r = http()[method](`/api/v1${path}`).set('Cookie', cookies).set('x-orion-client', 'web').set('x-csrf-token', csrf);
    return body === undefined ? r : r.send(body as object);
  }
  const agentOps = () => agent.call.mock.calls.map((c) => c[0] as string);

  const protectedGets = [
    '/domains',
    '/subdomains',
    '/ssl',
    '/websites',
    '/applications',
    '/files/sites',
    '/databases',
    '/system/services',
    '/system/processes',
    '/logs/sources',
    '/backups',
    '/backups/targets',
    '/audit-logs',
    '/settings',
    '/auth/reauth',
    '/hosting/external-sites',
    '/server-config/nginx',
    '/server-config/nginx/file?path=/etc/nginx/nginx.conf',
    '/server-config/snapshots',
    '/certificates',
    '/fs/list?path=/',
    '/fs/read?path=/etc/hostname',
    '/fs/find?path=/etc&query=ssh',
    '/fs/download?path=/etc/hostname',
    '/fs/trash',
    '/databases/engines',
    '/backups/found',
  ];

  it.each(protectedGets)('oturumsuz GET %s isteğini 401 ile reddeder', async (path) => {
    const res = await http().get(`/api/v1${path}`).expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('sahte oturum çereziyle erişimi reddeder', async () => {
    await http().get('/api/v1/backups').set('Cookie', 'orion_session=' + 'a'.repeat(64)).expect(401);
  });

  const mutations: Array<[string, string, unknown]> = [
    ['post', '/backups', { type: 'database', name: 'x' }],
    ['post', '/databases', { name: 'x' }],
    ['post', '/system/services/nginx/restart', undefined],
    ['post', '/files/domain/cxxxxxxxxxxxxxxxxxxxxxxx/delete', { paths: ['a'] }],
    ['put', '/settings/backup', { retention: 3 }],
    ['post', '/fs/delete', { paths: ['/tmp/x'] }],
    ['post', '/server-config/nginx/delete', { path: '/etc/nginx/sites-available/x' }],
    ['post', '/certificates/delete', { name: 'x.com' }],
    ['delete', '/hosting/external-sites/x.com', undefined],
  ];

  it.each(mutations)('CSRF token olmadan %s %s isteğini reddeder', async (method, path, body) => {
    const { cookies } = await login();
    const r = (http() as unknown as Record<string, (p: string) => request.Test>)[method](`/api/v1${path}`).set('Cookie', cookies).set('x-orion-client', 'web');
    await (body === undefined ? r : r.send(body as object)).expect(403);
    expect(agent.call).not.toHaveBeenCalled();
  });

  it('dosya yöneticisinde üst dizine çıkan yolları agent\'a göndermeden reddeder', async () => {
    for (const path of ['../../etc/passwd', 'public_html/../../..', 'a\\..\\b', 'x\u0000y']) {
      const res = await authed('get', `/files/domain/${domainId}/read?path=${encodeURIComponent(path)}`);
      expect(res.status).toBe(400);
    }
    const res = await authed('post', `/files/domain/${domainId}/rename`, { path: 'public_html/a', to: '../../../etc/cron.d/x' });
    expect(res.status).toBe(400);
    expect(agentOps()).not.toContain('fs.read');
    expect(agentOps()).not.toContain('fs.rename');
  });

  it('sunucu geneli dosya yöneticisinde göreli ve geçersiz yolları reddeder', async () => {
    await login();
    await prisma.session.updateMany({ where: { user: { username } }, data: { reauthAt: new Date() } });
    for (const path of ['etc/passwd', '../etc/passwd', '/var/www/../../etc/shadow', '/tmp/x\u0000y', '']) {
      expect((await authed('get', `/fs/read?path=${encodeURIComponent(path)}`)).status).toBe(400);
      expect((await authed('post', '/fs/delete', { paths: [path] })).status).toBe(400);
      expect((await authed('post', '/fs/move', { paths: ['/tmp/a'], to: path })).status).toBe(400);
    }
    expect((await authed('post', '/fs/chmod', { paths: ['/tmp/a'], mode: '777;id' })).status).toBe(400);
    expect((await authed('post', '/fs/chown', { paths: ['/tmp/a'], owner: 'root;id' })).status).toBe(400);
    expect((await authed('post', '/server-config/nginx', { name: '../../cron.d/x', content: 'x', enable: false })).status).toBe(400);
    expect((await authed('post', '/server-config/nginx/enable', { path: '/etc/nginx/../cron.d/x', enabled: true })).status).toBe(400);
    expect((await authed('post', '/certificates/delete', { name: '../../etc' })).status).toBe(400);
    expect(agent.call).not.toHaveBeenCalled();
  });

  it('root yetkili işlemler yeniden doğrulama ister ve agent\'a ulaşmaz', async () => {
    await login();
    await prisma.session.updateMany({ where: { user: { username } }, data: { reauthAt: new Date(Date.now() - 3_600_000) } });
    const list: Array<['get' | 'post' | 'put' | 'delete', string, unknown?]> = [
      ['get', '/auth/reauth'],
      ['get', '/fs/download?path=/etc/hostname'],
      ['post', '/fs/write', { path: '/tmp/a', content: 'x', create: true }],
      ['post', '/fs/delete', { paths: ['/tmp/a'] }],
      ['post', '/fs/chmod', { paths: ['/tmp/a'], mode: '644' }],
      ['post', '/fs/chown', { paths: ['/tmp/a'], owner: 'root' }],
      ['put', '/server-config/nginx/file', { path: '/etc/nginx/nginx.conf', content: 'x', sha256: 'a'.repeat(64) }],
      ['delete', '/hosting/external-sites/x.com'],
      ['delete', '/databases/x?engine=mysql'],
      ['post', '/databases/users/password', { username: 'x', password: 'abcdefgh1' }],
      ['post', '/backups/found/extract', { path: '/root/a.tar.gz', to: '/root/b' }],
      ['post', '/certificates/renew', { name: 'x.com' }],
    ];
    for (const [m, p, b] of list) {
      const res = await authed(m, p, b);
      expect(`${p} ${res.status} ${res.body.error?.code}`).toBe(`${p} 403 REAUTH_REQUIRED`);
    }
    expect(agent.call).not.toHaveBeenCalled();
  });

  it('servis adında ve işleminde kabuk karakterlerini reddeder', async () => {
    for (const name of ['nginx;reboot', 'nginx%20%26%26%20id', '$(id)', 'a'.repeat(200)]) {
      const res = await authed('post', `/system/services/${name}/restart`);
      expect([400, 404]).toContain(res.status);
    }
    expect((await authed('post', '/system/services/nginx/mask')).status).toBe(400);
    expect((await authed('get', '/system/services/nginx/logs?cursor=s%3D1%3B%20rm%20-rf')).status).toBe(400);
    expect(agentOps()).not.toContain('service.action');
    expect(agentOps()).not.toContain('service.logs');
  });

  it('veritabanı adlarında SQL enjeksiyonunu reddeder', async () => {
    for (const name of ["x'; DROP DATABASE mysql; --", 'a`b', 'mysql.user', '../x']) {
      const res = await authed('post', '/databases', { name });
      expect(res.status).toBe(400);
    }
    const res = await authed('post', '/backups', { type: 'database', name: "x'--" });
    expect(res.status).toBe(400);
    expect(agentOps().filter((o) => o.startsWith('db.') && o !== 'db.list')).toEqual([]);
  });

  it('yedek kimliğinde yol enjeksiyonunu reddeder', async () => {
    await prisma.session.updateMany({ where: { user: { username } }, data: { reauthAt: new Date() } });
    for (const id of ['..%2F..%2Fetc%2Fpasswd', 'cABC', 'c' + 'a'.repeat(40)]) {
      const res = await authed('get', `/backups/${id}/download`);
      expect([400, 404]).toContain(res.status);
    }
    expect(agent.openBackup).not.toHaveBeenCalled();
  });

  it('log uç noktalarında serbest dosya adını kabul etmez', async () => {
    const res = await authed('get', `/logs/site/domain/${domainId}/..%2F..%2Fetc%2Fshadow`);
    expect([400, 404]).toContain(res.status);
    expect((await authed('get', `/logs/site/domain/${domainId}/access?path=/etc/shadow`)).status).toBe(400);
    expect(agentOps()).not.toContain('site.logs');
  });

  it('yedek geri yükleme ve silme yeniden doğrulama ister', async () => {
    const b = await prisma.backup.create({ data: { kind: 'DATABASE', target: 'sec_db', status: 'SUCCEEDED', sha256: 'a'.repeat(64) } });
    try {
      await prisma.session.updateMany({ where: { user: { username } }, data: { reauthAt: new Date(Date.now() - 3_600_000) } });
      for (const [m, p] of [
        ['post', `/backups/${b.id}/restore`],
        ['delete', `/backups/${b.id}`],
        ['post', '/system/services/nginx/stop'],
      ] as const) {
        const res = await authed(m, p);
        expect(res.status).toBe(403);
        expect(res.body.error.code).toBe('REAUTH_REQUIRED');
      }
      expect(agent.call).not.toHaveBeenCalled();
    } finally {
      await prisma.backup.delete({ where: { id: b.id } });
    }
  });

  it('5 hatalı denemeden sonra hesabı kilitler; doğru parola da kabul edilmez', async () => {
    for (let i = 0; i < 5; i++) {
      await http().post('/api/v1/auth/login').set('x-orion-client', 'web').send({ username: lockUser, password: 'yanlis-parola-123' }).expect(401);
    }
    const res = await http().post('/api/v1/auth/login').set('x-orion-client', 'web').send({ username: lockUser, password });
    expect(res.status).not.toBe(200);
    expect(JSON.stringify(res.body)).toMatch(/kilit/i);
  });

  it('giriş uç noktasında hız sınırı uygular', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await http().post('/api/v1/auth/login').set('x-orion-client', 'web').send({ username: `yok_${stamp}`, password: 'x'.repeat(12) });
      statuses.push(r.status);
    }
    expect(statuses).toContain(429);
  });

  it('hata yanıtlarında yığın izi veya iç yol sızdırmaz', async () => {
    agent.call.mockRejectedValueOnce(new Error('boom at /opt/orion/secret.ts:12'));
    const res = await authed('get', '/system/services');
    expect(JSON.stringify(res.body)).not.toMatch(/\.ts:\d+|stack/i);
  });
});
