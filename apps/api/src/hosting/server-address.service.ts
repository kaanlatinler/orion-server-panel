import { Injectable } from '@nestjs/common';
import { isIP } from 'node:net';
import { AgentClient } from '../agent/agent.client';
import { SettingsService } from '../settings/settings.service';

export interface ServerAddresses {
  ipv4: string | null;
  ipv6: string | null;
  source: 'settings' | 'detected';
  /** Algılanan IPv4 özel ağ adresiyse (NAT), DNS için genel IP ayarlardan girilmeli. */
  privateIpv4: boolean;
}

function isPrivateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function isGlobalV6(ip: string): boolean {
  const l = ip.toLowerCase();
  return !(l.startsWith('fe80') || l.startsWith('fc') || l.startsWith('fd') || l === '::1');
}

@Injectable()
export class ServerAddressService {
  constructor(
    private readonly agent: AgentClient,
    private readonly settings: SettingsService,
  ) {}

  async get(): Promise<ServerAddresses> {
    const general = await this.settings.get('panel.general');
    let ipv4: string | null = general.publicIpv4 || null;
    let ipv6: string | null = general.publicIpv6 || null;
    const fromSettings = !!(ipv4 || ipv6);
    if (!ipv4 || !ipv6) {
      const info = await this.agent.call('system.info', {});
      const v4s = info.ipv4.filter((ip) => isIP(ip) === 4);
      ipv4 ??= v4s.find((ip) => !isPrivateV4(ip)) ?? v4s[0] ?? null;
      ipv6 ??= info.ipv6.find(isGlobalV6) ?? null;
    }
    return {
      ipv4,
      ipv6,
      source: fromSettings ? 'settings' : 'detected',
      privateIpv4: !!ipv4 && isPrivateV4(ipv4) && !general.publicIpv4,
    };
  }

  async expectedIps(): Promise<string[]> {
    const a = await this.get();
    return [a.ipv4, a.ipv6].filter((x): x is string => !!x);
  }
}
