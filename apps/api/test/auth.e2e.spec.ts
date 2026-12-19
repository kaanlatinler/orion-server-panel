/**
 * Uçtan uca güvenlik testleri: gerçek MySQL veritabanı gerektirir.
 * Çalıştırma: E2E_DATABASE_URL=mysql://... npm test
 * (Test kendi kullanıcısını oluşturur ve sonunda siler.)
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

describeDb('Kimlik doğrulama ve güvenlik (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const username = `e2e_${Date.now()}`;
  const password = 'E2eTestParola123';
  const agent = { call: jest.fn() };

  beforeAll(async () => {
    process.env.DATABASE_URL = dbUrl;
    process.env.APP_SECRET = 'c'.repeat(64);
    process.env.AGENT_TOKEN = 't'.repeat(32);
    process.env.AGENT_URL = 'http://127.0.0.1:1';
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AgentClient)
      .useValue(agent)
      .compile();
    app = mod.createNestApplication();
    configureApp(app, app.get<AppConfig>(APP_CONFIG));
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.create({ data: { username, passwordHash: await new PasswordService().hash(password) } });
  });

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { username } });
    await prisma?.auditLog.deleteMany({ where: { username } });
    await app?.close();
  });

  const http = () => request(app.getHttpServer());

  async function login() {
    const res = await http()
      .post('/api/v1/auth/login')
      .set('x-orion-client', 'web')
      .send({ username, password })
      .expect(200);
    const cookies = res.headers['set-cookie'] as unknown as string[];
    const csrf = /orion_csrf=([^;]+)/.exec(cookies.join(';'))?.[1] ?? '';
    return { cookies, csrf };
  }

  it('oturumsuz istekleri 401 ile reddeder', async () => {
    const res = await http().get('/api/v1/dashboard/summary').expect(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('istemci başlığı olmayan giriş denemesini reddeder', async () => {
    await http().post('/api/v1/auth/login').send({ username, password }).expect(403);
  });

  it('oturum çerezini HttpOnly + SameSite=Strict olarak ayarlar', async () => {
    const { cookies } = await login();
    const session = cookies.find((c) => c.startsWith('orion_session='));
    expect(session).toMatch(/HttpOnly/);
    expect(session).toMatch(/SameSite=Strict/);
  });

  it('CSRF token olmadan veya yanlış token ile durum değiştiren isteği reddeder', async () => {
    const { cookies, csrf } = await login();
    await http().post('/api/v1/auth/logout').set('Cookie', cookies).set('x-orion-client', 'web').expect(403);
    await http().post('/api/v1/auth/logout').set('Cookie', cookies).set('x-orion-client', 'web').set('x-csrf-token', 'x' + csrf.slice(1)).expect(403);
    await http().post('/api/v1/auth/logout').set('Cookie', cookies).set('x-orion-client', 'web').set('x-csrf-token', csrf).expect(200);
    // Çıkıştan sonra oturum geçersiz.
    await http().get('/api/v1/auth/me').set('Cookie', cookies).expect(401);
  });

  it('kritik işlemde yeniden doğrulama penceresi dolmuşsa REAUTH_REQUIRED döner', async () => {
    const { cookies, csrf } = await login();
    await prisma.session.updateMany({ where: { user: { username } }, data: { reauthAt: new Date(Date.now() - 3_600_000) } });
    const res = await http()
      .post('/api/v1/system/reboot')
      .set('Cookie', cookies)
      .set('x-orion-client', 'web')
      .set('x-csrf-token', csrf)
      .send({ confirm: 'host' })
      .expect(403);
    expect(res.body.error.code).toBe('REAUTH_REQUIRED');
    expect(agent.call).not.toHaveBeenCalledWith('system.reboot', expect.anything());

    await http().post('/api/v1/auth/reauth').set('Cookie', cookies).set('x-orion-client', 'web').set('x-csrf-token', csrf).send({ password }).expect(200);
    agent.call.mockResolvedValueOnce({ hostname: 'host' }).mockResolvedValueOnce({ scheduledAt: 'now' });
    await http()
      .post('/api/v1/system/reboot')
      .set('Cookie', cookies)
      .set('x-orion-client', 'web')
      .set('x-csrf-token', csrf)
      .send({ confirm: 'host' })
      .expect(202);
  });

  it('IP allowlist, mevcut IP’yi dışlayan listeyi kaydetmeyi reddeder (kendini kilitleme koruması)', async () => {
    const { cookies, csrf } = await login();
    const res = await http()
      .put('/api/v1/settings/security/ip-allowlist')
      .set('Cookie', cookies)
      .set('x-orion-client', 'web')
      .set('x-csrf-token', csrf)
      .send({ entries: ['203.0.113.0/24'] })
      .expect(400);
    expect(res.body.error.message).toMatch(/erişiminizi kaybedersiniz/);
  });
});
