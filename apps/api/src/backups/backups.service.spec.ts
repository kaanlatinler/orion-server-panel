import { BackupTrigger } from '@prisma/client';
import { BackupsService } from './backups.service';

function make(settings: Record<string, unknown>) {
  const store: Record<string, unknown> = { ...settings };
  const prisma = {
    domain: { findMany: jest.fn().mockResolvedValue([{ id: 'd1' }]) },
    subdomain: { findMany: jest.fn().mockResolvedValue([{ id: 's1' }, { id: 's2' }]) },
  };
  const settingsSvc = {
    get: jest.fn(async (k: string) => store[k]),
    set: jest.fn(async (k: string, v: unknown) => {
      store[k] = v;
      return v;
    }),
  };
  const agent = {
    call: jest.fn(async (op: string) => {
      if (op === 'db.engines') return [{ engine: 'mysql', running: true }, { engine: 'postgres', running: false }];
      if (op === 'db.list') return { databases: [{ name: 'shop', protected: false }, { name: 'orion', protected: true }] };
      if (op === 'site.external.list')
        return [
          { hostname: 'old.com', kind: 'static', root: '/srv/old', enabled: true },
          { hostname: 'www2.old.com', kind: 'static', root: '/srv/old', enabled: true },
          { hostname: 'panel.com', kind: 'proxy', appDir: '/opt/orion', enabled: true, panel: true },
          { hostname: 'r.com', kind: 'redirect', enabled: true },
        ];
      throw new Error(op);
    }),
  };
  const svc = new BackupsService(prisma as never, agent as never, {} as never, {} as never, settingsSvc as never);
  const create = jest.spyOn(svc, 'create').mockResolvedValue({} as never);
  return { svc, create, store };
}

const general = (over: Record<string, unknown> = {}) => ({
  retention: 7,
  scheduleEnabled: true,
  scheduleHour: 3,
  includeSites: true,
  includeDatabases: true,
  includeExternal: true,
  includeConfig: true,
  ...over,
});

describe('otomatik yedekleme zamanlaması', () => {
  it('yalnızca ayarlanan saatte ve günde bir kez çalışır', async () => {
    const { svc, create, store } = make({ 'backup.general': general(), 'backup.state': { lastScheduledDate: '' } });
    await svc.scheduleTick(new Date(2026, 11, 19, 2, 59));
    expect(create).not.toHaveBeenCalled();
    await svc.scheduleTick(new Date(2026, 11, 19, 3, 0));
    expect(create).toHaveBeenCalledTimes(6); // yapılandırma + 1 alan adı + 2 alt alan adı + 1 panel dışı site + 1 veritabanı
    expect(create.mock.calls.every((c) => c[1] === BackupTrigger.SCHEDULED)).toBe(true);
    expect(store['backup.state']).toEqual({ lastScheduledDate: '2026-12-19' });
    await svc.scheduleTick(new Date(2026, 11, 19, 3, 30));
    expect(create).toHaveBeenCalledTimes(6);
  });

  it('kapalıysa veya kapsam dışıysa yedek almaz', async () => {
    const off = make({ 'backup.general': general({ scheduleEnabled: false }), 'backup.state': { lastScheduledDate: '' } });
    await off.svc.scheduleTick(new Date(2026, 11, 19, 3, 0));
    expect(off.create).not.toHaveBeenCalled();
    const dbOnly = make({ 'backup.general': general({ includeSites: false, includeExternal: false, includeConfig: false }), 'backup.state': { lastScheduledDate: '' } });
    await dbOnly.svc.scheduleTick(new Date(2026, 11, 19, 3, 0));
    expect(dbOnly.create).toHaveBeenCalledTimes(1);
  });
});
