import { loadConfig } from '../config/config';
import { CryptoService } from './crypto.service';

const env = {
  DATABASE_URL: 'mysql://x@localhost/x',
  APP_SECRET: 'a'.repeat(64),
  AGENT_TOKEN: 't'.repeat(32),
};

describe('CryptoService', () => {
  const crypto = new CryptoService(loadConfig(env));

  it('AES-256-GCM ile şifreler ve çözer', () => {
    const enc = crypto.encrypt('ghp_secret_token');
    expect(enc).not.toContain('ghp_secret_token');
    expect(enc.startsWith('v1.')).toBe(true);
    expect(crypto.decrypt(enc)).toBe('ghp_secret_token');
  });

  it('her şifrelemede farklı IV kullanır', () => {
    expect(crypto.encrypt('x')).not.toBe(crypto.encrypt('x'));
  });

  it('değiştirilmiş şifreli veriyi reddeder', () => {
    const enc = crypto.encrypt('hello');
    const parts = enc.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => crypto.decrypt(parts.join('.'))).toThrow();
  });

  it('farklı anahtarla şifrelenmiş veriyi çözemez', () => {
    const other = new CryptoService(loadConfig({ ...env, APP_SECRET: 'b'.repeat(64) }));
    expect(() => other.decrypt(crypto.encrypt('hello'))).toThrow();
  });

  it('safeEqual uzunluk farkında güvenli davranır', () => {
    expect(crypto.safeEqual('abc', 'abc')).toBe(true);
    expect(crypto.safeEqual('abc', 'abd')).toBe(false);
    expect(crypto.safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('loadConfig', () => {
  it('production ortamında TCP agent adresini reddeder', () => {
    expect(() => loadConfig({ ...env, NODE_ENV: 'production', AGENT_URL: 'http://127.0.0.1:7070' })).toThrow(/Unix socket/);
  });
  it('kısa APP_SECRET değerini reddeder', () => {
    expect(() => loadConfig({ ...env, APP_SECRET: 'abc' })).toThrow(/APP_SECRET/);
  });
});
