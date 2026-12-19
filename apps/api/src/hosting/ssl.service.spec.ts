import { SslStatus } from '@prisma/client';
import { statusFromInfo } from './ssl.service';

const DAY = 86_400_000;
const info = (daysLeft: number, exists = true) => ({
  exists,
  names: ['a.com'],
  issuer: "Let's Encrypt R11",
  notBefore: new Date(Date.now() - 10 * DAY).toISOString(),
  notAfter: new Date(Date.now() + daysLeft * DAY).toISOString(),
  staging: false,
});

describe('statusFromInfo', () => {
  it('kalan süreye göre durum üretir', () => {
    expect(statusFromInfo(info(60))).toBe(SslStatus.ACTIVE);
    expect(statusFromInfo(info(10))).toBe(SslStatus.EXPIRING);
    expect(statusFromInfo(info(-1))).toBe(SslStatus.EXPIRED);
    expect(statusFromInfo(info(60, false))).toBe(SslStatus.FAILED);
  });
});
