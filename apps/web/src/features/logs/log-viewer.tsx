'use client';
import { ArrowDownToLine, Pause, Play, RotateCw, Search } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/switch';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface LogLine {
  time?: string;
  level: LogLevel;
  text: string;
}
/** Agent'tan gelen log yanıtı: journal (cursor) veya dosya (offset/inode). */
export interface LogResponse {
  lines: LogLine[];
  truncated: boolean;
  cursor?: string;
  offset?: number;
  inode?: number;
  exists?: boolean;
  rotated?: boolean;
}

const MAX_LINES = 5000;
const POLL_MS = 2000;

interface Filters {
  grep: string;
  minLevel: '' | LogLevel;
  lines: string;
  since: string;
  until: string;
}

const emptyFilters: Filters = { grep: '', minLevel: '', lines: '500', since: '', until: '' };

/** datetime-local değeri (yerel saat) -> ISO */
function toIso(local: string): string | undefined {
  if (!local) return undefined;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function buildQuery(f: Filters, extra: Record<string, string | number | undefined> = {}): string {
  const p = new URLSearchParams();
  p.set('lines', f.lines);
  if (f.grep.trim()) p.set('grep', f.grep.trim());
  if (f.minLevel) p.set('minLevel', f.minLevel);
  const since = toIso(f.since);
  const until = toIso(f.until);
  if (since) p.set('since', since);
  if (until) p.set('until', until);
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') p.set(k, String(v));
  return p.toString();
}

const levelClass: Record<LogLevel, string> = {
  error: 'text-red-600 dark:text-red-400',
  warn: 'text-amber-600 dark:text-amber-400',
  info: 'text-foreground/85',
  debug: 'text-muted-foreground',
};

const timeFmt = new Intl.DateTimeFormat('tr-TR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * Ortak log görüntüleyici: arama, seviye, tarih aralığı ve canlı takip.
 * Canlı takipte yalnızca yeni satırlar istenir (journal cursor veya dosya konumu).
 */
export function LogViewer({ url, emptyText = 'Bu aralıkta log kaydı yok.', className }: { url: string; emptyText?: string; className?: string }) {
  const [draft, setDraft] = useState<Filters>(emptyFilters);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [lines, setLines] = useState<LogLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(true);
  const [truncated, setTruncated] = useState(false);
  const [missing, setMissing] = useState(false);
  const pos = useRef<{ cursor?: string; offset?: number; inode?: number }>({});
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const gen = useRef(0);

  const scrollToEnd = useCallback(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, []);

  const remember = (r: LogResponse) => {
    pos.current = { cursor: r.cursor, offset: r.offset, inode: r.inode };
  };

  // İlk yükleme (filtre veya kaynak değişince).
  const load = useCallback(async () => {
    const g = ++gen.current;
    setLoading(true);
    setError(null);
    try {
      const r = await api<LogResponse>(`${url}?${buildQuery(filters)}`);
      if (g !== gen.current) return;
      setLines(r.lines);
      setTruncated(r.truncated);
      setMissing(r.exists === false);
      remember(r);
      stick.current = true;
      requestAnimationFrame(scrollToEnd);
    } catch (e) {
      if (g === gen.current) setError(errorMessage(e));
    } finally {
      if (g === gen.current) setLoading(false);
    }
  }, [url, filters, scrollToEnd]);

  useEffect(() => {
    void load();
  }, [load]);

  // Canlı takip: bitiş tarihi seçiliyse kapalıdır.
  const canFollow = !filters.until;
  useEffect(() => {
    if (!live || !canFollow || loading || error) return;
    let stopped = false;
    const g = gen.current;
    const tick = async () => {
      const { cursor, offset, inode } = pos.current;
      const extra = cursor !== undefined ? { cursor } : offset !== undefined ? { offset: offset || undefined, inode } : {};
      try {
        const r = await api<LogResponse>(`${url}?${buildQuery({ ...filters, lines: '5000' }, extra)}`);
        if (stopped || g !== gen.current) return;
        remember(r);
        if (r.rotated) {
          setLines(r.lines.slice(-MAX_LINES));
        } else if (r.lines.length) {
          setLines((prev) => {
            const next = prev.concat(r.lines);
            return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
          });
        }
        setMissing(r.exists === false);
        requestAnimationFrame(scrollToEnd);
      } catch {
        // Geçici hatada bir sonraki turda yeniden denenir.
      }
    };
    const id = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [live, canFollow, loading, error, url, filters, scrollToEnd]);

  const apply = (e?: React.FormEvent) => {
    e?.preventDefault();
    setFilters({ ...draft });
  };

  return (
    <div className={cn('flex min-h-0 flex-col gap-3', className)}>
      <form onSubmit={apply} className="flex flex-wrap items-end gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder="Logda ara" value={draft.grep} maxLength={200} onChange={(e) => setDraft({ ...draft, grep: e.target.value })} />
        </div>
        <Select aria-label="Seviye" className="w-36" value={draft.minLevel} onChange={(e) => setDraft({ ...draft, minLevel: e.target.value as Filters['minLevel'] })}>
          <option value="">Tüm seviyeler</option>
          <option value="info">Bilgi ve üstü</option>
          <option value="warn">Uyarı ve üstü</option>
          <option value="error">Yalnızca hata</option>
        </Select>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Başlangıç
          <Input type="datetime-local" className="w-48" value={draft.since} onChange={(e) => setDraft({ ...draft, since: e.target.value })} />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Bitiş
          <Input type="datetime-local" className="w-48" value={draft.until} onChange={(e) => setDraft({ ...draft, until: e.target.value })} />
        </label>
        <Select aria-label="Satır sayısı" className="w-28" value={draft.lines} onChange={(e) => setDraft({ ...draft, lines: e.target.value })}>
          {['200', '500', '1000', '5000'].map((n) => (
            <option key={n} value={n}>
              {n} satır
            </option>
          ))}
        </Select>
        <Button type="submit" variant="secondary">
          Uygula
        </Button>
        {(draft.grep || draft.minLevel || draft.since || draft.until) && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setDraft(emptyFilters);
              setFilters(emptyFilters);
            }}
          >
            Temizle
          </Button>
        )}
      </form>

      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          {canFollow ? (
            <span className="flex items-center gap-1.5">
              <span className={cn('size-1.5 rounded-full', live ? 'animate-pulse bg-emerald-500' : 'bg-muted-foreground/50')} />
              {live ? 'Canlı takip açık' : 'Canlı takip duraklatıldı'}
            </span>
          ) : (
            <span>Bitiş tarihi seçildiği için canlı takip kapalı</span>
          )}
          <span>·</span>
          <span className="tabular">{lines.length} satır</span>
          {truncated && <span>(daha eski kayıtlar var; aralığı daraltın veya satır sayısını artırın)</span>}
        </div>
        <div className="flex items-center gap-1">
          {canFollow && (
            <Button size="sm" variant="ghost" onClick={() => setLive((v) => !v)}>
              {live ? <Pause /> : <Play />}
              {live ? 'Duraklat' : 'Devam et'}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              stick.current = true;
              scrollToEnd();
            }}
          >
            <ArrowDownToLine />
            Sona git
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void load()} loading={loading}>
            <RotateCw />
            Yenile
          </Button>
        </div>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : (
        <div
          ref={box}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
          className="h-[min(65vh,720px)] overflow-auto rounded-md border bg-muted/30 py-2 font-mono text-[12px] leading-[1.55]"
        >
          {loading && !lines.length ? (
            <div className="px-3 text-muted-foreground">Yükleniyor…</div>
          ) : !lines.length ? (
            <div className="px-3 text-muted-foreground">{missing ? 'Log dosyası henüz oluşmamış.' : emptyText}</div>
          ) : (
            lines.map((l, i) => (
              <div key={i} className={cn('flex gap-3 px-3 hover:bg-muted/60', levelClass[l.level])}>
                <span className="w-[8.5rem] shrink-0 select-none text-muted-foreground tabular">{l.time ? timeFmt.format(new Date(l.time)) : ''}</span>
                <span className="min-w-0 whitespace-pre-wrap break-all">{l.text || ' '}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
