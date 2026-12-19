import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Observable, Subject, share } from 'rxjs';
import { AgentClient } from '../agent/agent.client';
import type { MetricsSample } from '../agent/agent.types';
import { AppError } from '../common/app-error';

export type MetricsEvent = { type: 'sample'; sample: MetricsSample } | { type: 'error'; message: string };

const INTERVAL_MS = 2000;

/**
 * Canlı metrikler için tek bir paylaşılan agent sorgulayıcısı.
 * Bağlı istemci yokken agent'a istek atılmaz.
 */
@Injectable()
export class MetricsHub implements OnModuleDestroy {
  private readonly logger = new Logger(MetricsHub.name);
  private readonly destroy$ = new Subject<void>();
  readonly stream$: Observable<MetricsEvent>;

  constructor(private readonly agent: AgentClient) {
    this.stream$ = new Observable<MetricsEvent>((subscriber) => {
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;
      const tick = async () => {
        try {
          const sample = await this.agent.call('system.metrics', {});
          if (!stopped) subscriber.next({ type: 'sample', sample });
        } catch (err) {
          const message = err instanceof AppError ? err.message : 'Metrikler alınamadı.';
          if (!stopped) subscriber.next({ type: 'error', message });
        }
        if (!stopped) timer = setTimeout(tick, INTERVAL_MS);
      };
      void tick();
      const sub = this.destroy$.subscribe(() => subscriber.complete());
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        sub.unsubscribe();
      };
    }).pipe(share());
  }

  onModuleDestroy(): void {
    this.logger.log('Metrik akışı kapatılıyor');
    this.destroy$.next();
  }
}
