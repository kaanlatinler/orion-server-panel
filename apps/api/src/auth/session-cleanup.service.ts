import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { SessionService } from './session.service';

const INTERVAL_MS = 15 * 60_000;

@Injectable()
export class SessionCleanupService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SessionCleanupService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly sessions: SessionService) {}

  onApplicationBootstrap(): void {
    const run = () =>
      this.sessions
        .purgeExpired()
        .then((n) => n > 0 && this.logger.log(`${n} süresi dolmuş oturum temizlendi`))
        .catch((e: Error) => this.logger.warn(`Oturum temizliği başarısız: ${e.message}`));
    void run();
    this.timer = setInterval(run, INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
