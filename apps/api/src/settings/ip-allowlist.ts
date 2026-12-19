import { BlockList, isIP } from 'node:net';

/** "1.2.3.4", "10.0.0.0/8", "2001:db8::/32" gibi girdileri doğrular. */
export function isValidCidr(entry: string): boolean {
  const [addr, prefix, extra] = entry.split('/');
  if (extra !== undefined || !addr) return false;
  const family = isIP(addr);
  if (!family) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  const p = Number(prefix);
  return family === 4 ? p >= 0 && p <= 32 : p >= 0 && p <= 128;
}

/** IPv4-mapped IPv6 adreslerini (::ffff:1.2.3.4) IPv4'e indirger. */
export function normalizeIp(ip: string): string {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return m?.[1] ?? ip;
}

export function buildBlockList(entries: string[]): BlockList {
  const list = new BlockList();
  for (const entry of entries) {
    const [addr, prefix] = entry.split('/') as [string, string | undefined];
    const type = isIP(addr) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) list.addAddress(addr, type);
    else list.addSubnet(addr, Number(prefix), type);
  }
  return list;
}

/** Liste boşsa herkese izin verilir. */
export function isIpAllowed(entries: string[], ip: string): boolean {
  if (entries.length === 0) return true;
  const normalized = normalizeIp(ip);
  const family = isIP(normalized);
  if (!family) return false;
  return buildBlockList(entries).check(normalized, family === 6 ? 'ipv6' : 'ipv4');
}
