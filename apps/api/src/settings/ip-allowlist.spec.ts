import { isIpAllowed, isValidCidr, normalizeIp } from './ip-allowlist';

describe('ip-allowlist', () => {
  it('geçerli ve geçersiz CIDR girdilerini ayırt eder', () => {
    for (const ok of ['1.2.3.4', '10.0.0.0/8', '0.0.0.0/0', '2001:db8::/32', '::1']) expect(isValidCidr(ok)).toBe(true);
    for (const bad of ['', '1.2.3', '10.0.0.0/33', '2001:db8::/129', '1.2.3.4/8/1', 'abc', '1.2.3.4/x', '1.2.3.4; rm']) {
      expect(isValidCidr(bad)).toBe(false);
    }
  });

  it('boş liste herkese izin verir', () => {
    expect(isIpAllowed([], '8.8.8.8')).toBe(true);
  });

  it('CIDR ve tekil adres eşleştirir, IPv4-mapped IPv6 adresini normalize eder', () => {
    const list = ['10.0.0.0/8', '203.0.113.7'];
    expect(isIpAllowed(list, '10.20.30.40')).toBe(true);
    expect(isIpAllowed(list, '::ffff:10.1.1.1')).toBe(true);
    expect(isIpAllowed(list, '203.0.113.7')).toBe(true);
    expect(isIpAllowed(list, '203.0.113.8')).toBe(false);
    expect(isIpAllowed(list, 'garbage')).toBe(false);
    expect(normalizeIp('::ffff:1.2.3.4')).toBe('1.2.3.4');
  });
});
