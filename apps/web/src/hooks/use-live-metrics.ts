'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { MetricsSample } from '@/lib/types';

const WINDOW_MS = 30 * 60_000;

export type StreamState = 'connecting' | 'live' | 'error';

/**
 * Agent'taki son 30 dakikalık geçmişle başlar, ardından SSE ile canlı örnekleri ekler.
 * Bağlantı koparsa tarayıcı EventSource'u otomatik yeniden bağlanır.
 */
export function useLiveMetrics() {
  const [samples, setSamples] = useState<MetricsSample[]>([]);
  const [state, setState] = useState<StreamState>('connecting');
  const [error, setError] = useState<string>();
  const lastTs = useRef(0);

  useEffect(() => {
    let closed = false;
    const append = (incoming: MetricsSample[]) => {
      const fresh = incoming.filter((s) => s.ts > lastTs.current);
      if (fresh.length === 0) return;
      lastTs.current = fresh[fresh.length - 1]!.ts;
      setSamples((prev) => {
        const cutoff = Date.now() - WINDOW_MS;
        return [...prev, ...fresh].filter((s) => s.ts >= cutoff);
      });
    };

    api<{ samples: MetricsSample[] }>('/system/metrics/history')
      .then((h) => !closed && append(h.samples))
      .catch(() => undefined);

    const es = new EventSource('/api/v1/system/metrics/stream', { withCredentials: true });
    es.addEventListener('sample', (e) => {
      append([JSON.parse((e as MessageEvent<string>).data) as MetricsSample]);
      setState('live');
      setError(undefined);
    });
    es.addEventListener('error', (e) => {
      const data = (e as MessageEvent<string>).data;
      if (data) {
        try {
          setError((JSON.parse(data) as { message: string }).message);
        } catch {
          /* yok say */
        }
      }
      setState('error');
    });
    return () => {
      closed = true;
      es.close();
    };
  }, []);

  return { samples, latest: samples[samples.length - 1], state, error };
}
