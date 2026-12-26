import { Injectable, Logger } from '@nestjs/common';
import { AgentClient } from '../agent/agent.client';
import type { ExternalSite } from '../agent/agent.types';

export interface ExternalSiteItem extends ExternalSite {
  /** Bağlı systemd servisinin durumu (servis izin listesinde ise). */
  serviceState: string | null;
  certDaysLeft: number | null;
}

/**
 * Panel kurulmadan önce elle yapılandırılmış siteleri salt okunur olarak listeler.
 * Bu sitelerin Nginx dosyalarına, sertifikalarına veya dosyalarına dokunulmaz.
 */
@Injectable()
export class ExternalSitesService {
  private readonly log = new Logger(ExternalSitesService.name);

  constructor(private readonly agent: AgentClient) {}

  async list(): Promise<ExternalSiteItem[]> {
    const sites = await this.agent.call('site.external.list', {});
    const states = new Map<string, string>();
    try {
      for (const s of await this.agent.call('service.list', {})) states.set(s.name.replace(/\.service$/, ''), s.activeState);
    } catch (err) {
      this.log.warn(`Servis durumları alınamadı: ${(err as Error).message}`);
    }
    const now = Date.now();
    return sites.map((s) => ({
      ...s,
      serviceState: s.service ? (states.get(s.service) ?? null) : null,
      certDaysLeft: s.certNotAfter ? Math.floor((new Date(s.certNotAfter).getTime() - now) / 86_400_000) : null,
    }));
  }
}
