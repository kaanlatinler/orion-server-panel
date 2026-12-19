import { AppError } from '../common/app-error';
import { AuthService, LOCK_DURATION_MS, MAX_FAILED_LOGINS } from './auth.service';
import { PasswordService } from './password.service';

function setup(user: Record<string, unknown> | null) {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(user),
      update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...user, ...data })),
    },
  };
  const passwords = {
    verify: jest.fn(async (_h: string, p: string) => p === 'DogruParola123'),
    burnTime: jest.fn().mockResolvedValue(undefined),
    needsRehash: jest.fn().mockReturnValue(false),
    hash: jest.fn(),
  } as unknown as PasswordService;
  const sessions = { create: jest.fn().mockResolvedValue({ token: 'tok', session: { id: 's1' } }) };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const svc = new AuthService(prisma as never, passwords, sessions as never, audit as never);
  return { svc, prisma, passwords, sessions, audit };
}

const baseUser = {
  id: 'u1',
  username: 'admin',
  passwordHash: 'h',
  failedLoginCount: 0,
  lockedUntil: null,
  email: null,
  displayName: null,
  lastLoginAt: null,
  lastLoginIp: null,
  passwordChangedAt: new Date(),
};

describe('AuthService.login', () => {
  it('bilinmeyen kullanıcıda zamanlama eşitlemesi yapar ve genel hata döner', async () => {
    const { svc, passwords } = setup(null);
    await expect(svc.login('ghost', 'x', '1.1.1.1', 'ua')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(passwords.burnTime).toHaveBeenCalled();
  });

  it('hatalı parolada sayacı artırır', async () => {
    const { svc, prisma } = setup({ ...baseUser });
    await expect(svc.login('admin', 'yanlis', '1.1.1.1', 'ua')).rejects.toBeInstanceOf(AppError);
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { failedLoginCount: 1 } });
  });

  it(`${MAX_FAILED_LOGINS}. hatalı denemede hesabı kilitler`, async () => {
    const { svc, prisma } = setup({ ...baseUser, failedLoginCount: MAX_FAILED_LOGINS - 1 });
    await expect(svc.login('admin', 'yanlis', '1.1.1.1', 'ua')).rejects.toBeInstanceOf(AppError);
    const data = prisma.user.update.mock.calls[0][0].data;
    expect(data.failedLoginCount).toBe(0);
    expect(data.lockedUntil.getTime()).toBeGreaterThan(Date.now() + LOCK_DURATION_MS - 5000);
  });

  it('kilitli hesapta doğru parolayla bile giriş yapılamaz', async () => {
    const { svc, sessions } = setup({ ...baseUser, lockedUntil: new Date(Date.now() + 60_000) });
    await expect(svc.login('admin', 'DogruParola123', '1.1.1.1', 'ua')).rejects.toMatchObject({ code: 'ACCOUNT_LOCKED' });
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it('başarılı girişte sayacı sıfırlar ve oturum oluşturur', async () => {
    const { svc, sessions, audit } = setup({ ...baseUser, failedLoginCount: 3 });
    const r = await svc.login('admin', 'DogruParola123', '1.1.1.1', 'ua');
    expect(r.token).toBe('tok');
    expect(sessions.create).toHaveBeenCalledWith('u1', '1.1.1.1', 'ua');
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'auth.login', status: 'SUCCESS' }));
    expect(r.user).not.toHaveProperty('passwordHash');
  });
});
