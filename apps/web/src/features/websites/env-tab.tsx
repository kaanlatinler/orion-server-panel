'use client';
import { Eye, EyeOff, FileText, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ErrorState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Textarea } from '@/components/ui/input';
import { FieldError } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { api, errorMessage } from '@/lib/api';
import type { WebsiteItem } from '@/lib/types';
import { useEnv, useWebsiteAction } from './queries';
import { parseEnvText, validateEnvKey } from './schemas';

interface Row {
  key: string;
  value: string;
}

const toRows = (env: Record<string, string>): Row[] => Object.entries(env).map(([key, value]) => ({ key, value }));
const toText = (rows: Row[]) => rows.filter((r) => r.key).map((r) => `${r.key}=${r.value}`).join('\n');

export function EnvTab({ w }: { w: WebsiteItem }) {
  const q = useEnv(w.id);
  if (q.isError) return <ErrorState message={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48 w-full" />;
  return <Editor w={w} env={q.data} />;
}

function Editor({ w, env }: { w: WebsiteItem; env: Record<string, string> }) {
  const initial = useMemo(() => toRows(env), [env]);
  const [rows, setRows] = useState<Row[]>(initial);
  const [bulk, setBulk] = useState<string | null>(null);
  const [reveal, setReveal] = useState(false);
  useEffect(() => setRows(initial), [initial]);

  const save = useWebsiteAction(
    (e: Record<string, string>) => api<{ count: number }>(`/websites/${w.id}/env`, { method: 'PUT', body: { env: e } }),
    w.application?.configured ? 'Ortam değişkenleri kaydedildi ve uygulama yeniden başlatıldı.' : 'Ortam değişkenleri kaydedildi.',
  );

  const errors = rows.map((r, i) => {
    if (!r.key && !r.value) return null;
    const e = validateEnvKey(r.key);
    if (e) return e;
    if (rows.findIndex((o) => o.key === r.key) !== i) return `${r.key} birden fazla kez tanımlı.`;
    if (/[\r\n]/.test(r.value)) return 'Değer satır sonu içeremez.';
    return null;
  });
  const bulkParsed = bulk !== null ? parseEnvText(bulk) : null;
  const dirty = bulk !== null ? true : JSON.stringify(rows.filter((r) => r.key || r.value)) !== JSON.stringify(initial);
  const invalid = bulk !== null ? !!bulkParsed && 'error' in bulkParsed : errors.some(Boolean);

  const submit = () => {
    if (bulk !== null) {
      if (bulkParsed && 'env' in bulkParsed) save.mutate(bulkParsed.env, { onSuccess: () => setBulk(null) });
      return;
    }
    const out: Record<string, string> = {};
    for (const r of rows) if (r.key) out[r.key] = r.value;
    save.mutate(out);
  };

  const where =
    w.type === 'PHP'
      ? 'PHP-FPM havuzuna env[] olarak verilir ve getenv() ile okunur. Laravel kullanıyorsanız .env dosyası öncelikli olabilir.'
      : w.application
        ? 'Uygulamaya systemd üzerinden verilir. PORT panel tarafından atanır.'
        : 'Derleme komutları sırasında kullanılır (ör. VITE_API_URL).';

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>Ortam değişkenleri</CardTitle>
          <CardDescription>
            Şifrelenerek saklanır. {where}
          </CardDescription>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" onClick={() => setReveal((v) => !v)} disabled={bulk !== null}>
            {reveal ? <EyeOff /> : <Eye />}
            {reveal ? 'Gizle' : 'Değerleri göster'}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => (bulk === null ? setBulk(toText(rows)) : setBulk(null))}>
            <FileText />
            {bulk === null ? '.env olarak düzenle' : 'Tablo görünümü'}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {bulk !== null ? (
          <div className="space-y-1.5">
            <Textarea rows={12} className="font-mono text-xs" value={bulk} onChange={(e) => setBulk(e.target.value)} spellCheck={false} aria-invalid={!!bulkParsed && 'error' in bulkParsed} />
            {bulkParsed && 'error' in bulkParsed ? (
              <FieldError message={bulkParsed.error} />
            ) : (
              <p className="text-xs text-muted-foreground">ANAHTAR=değer, her satıra bir tane. # ile başlayan satırlar yok sayılır. Kaydedince tüm liste bununla değişir.</p>
            )}
          </div>
        ) : (
          <>
            {rows.length === 0 && <p className="text-[13px] text-muted-foreground">Tanımlı ortam değişkeni yok.</p>}
            {rows.map((r, i) => (
              <div key={i} className="space-y-1">
                <div className="flex gap-2">
                  <Input
                    className="w-64 shrink-0 font-mono text-xs"
                    placeholder="ANAHTAR"
                    value={r.key}
                    aria-invalid={!!errors[i]}
                    onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, key: e.target.value.trim() } : x)))}
                  />
                  <Input
                    className="font-mono text-xs"
                    placeholder="değer"
                    type={reveal ? 'text' : 'password'}
                    autoComplete="off"
                    value={r.value}
                    onChange={(e) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                  />
                  <Button variant="ghost" size="icon" aria-label="Sil" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                    <Trash2 />
                  </Button>
                </div>
                {errors[i] && <FieldError message={errors[i]!} />}
              </div>
            ))}
            <Button variant="secondary" size="sm" onClick={() => setRows((rs) => [...rs, { key: '', value: '' }])}>
              <Plus />
              Değişken ekle
            </Button>
          </>
        )}
        <div className="flex justify-end gap-2 border-t pt-3">
          <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => (setRows(initial), setBulk(null))}>
            Geri al
          </Button>
          <Button onClick={submit} disabled={!dirty || invalid} loading={save.isPending}>
            Kaydet
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
