import { settingSchemas } from './settings.schema';

describe('settings şemaları', () => {
  const general = settingSchemas['panel.general'];

  it('boş girdi için varsayılanları üretir', () => {
    expect(general.parse(undefined)).toMatchObject({ defaultSiteRoot: '/var/www', defaultPhpVersion: '8.3' });
  });

  it('güvensiz site kök dizinini reddeder', () => {
    for (const bad of ['var/www', '/var/../etc', '/var/www;rm', '/var/www/$(id)']) {
      expect(general.safeParse({ defaultSiteRoot: bad }).success).toBe(false);
    }
  });

  it('bilinmeyen alanları reddeder', () => {
    expect(general.safeParse({ hacker: true }).success).toBe(false);
  });

  it('IP allowlist girdilerini doğrular', () => {
    const s = settingSchemas['security.ipAllowlist'];
    expect(s.safeParse(['10.0.0.0/8']).success).toBe(true);
    expect(s.safeParse(['10.0.0.0/99']).success).toBe(false);
  });
});
