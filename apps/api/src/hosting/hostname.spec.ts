import { normalizeHostname, normalizeLabel, resolveDocumentRoot } from './hostname';

describe('hostname', () => {
  it('alan adlarını normalize eder (IDN dahil)', () => {
    expect(normalizeHostname(' OrionDevelopment.com.tr. ')).toBe('oriondevelopment.com.tr');
    expect(normalizeHostname('örnek.com.tr')).toBe('xn--rnek-4qa.com.tr');
  });

  it('geçersiz girdileri reddeder', () => {
    for (const bad of ['http://a.com', 'a.com/x', 'a.com:80', '*.a.com', 'localhost', '1.2.3.4', 'a b.com', 'a.com;rm', '-a.com', '']) {
      expect(() => normalizeHostname(bad)).toThrow();
    }
  });

  it('alt alan adı etiketlerini doğrular', () => {
    expect(normalizeLabel('API')).toBe('api');
    for (const bad of ['a.b', '-api', 'api-', 'a_b', '', 'ap i']) expect(() => normalizeLabel(bad)).toThrow();
  });

  it('document root yolunu site köküyle sınırlar', () => {
    expect(resolveDocumentRoot('/var/www/a.com', 'public_html/public/')).toBe('/var/www/a.com/public_html/public');
    for (const bad of ['../b.com', 'public_html/../../etc', '', '/', 'logs', 'a b', 'x;y']) {
      expect(() => resolveDocumentRoot('/var/www/a.com', bad)).toThrow();
    }
  });
});
