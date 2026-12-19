'use client';
import { CheckCircle2, FileArchive, UploadCloud, XCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { FieldError, FieldHint, Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/switch';
import { errorMessage } from '@/lib/api';
import type { WebsiteItem } from '@/lib/types';
import { cn } from '@/lib/utils';
import { formatBytes } from './labels';
import { uploadFile, useInvalidateWebsites } from './queries';
import { appDirSchema } from './schemas';

interface Row {
  name: string;
  size: number;
  state: 'pending' | 'uploading' | 'done' | 'error';
  pct: number;
  message?: string;
}

export function UploadTab({ w }: { w: WebsiteItem }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dest, setDest] = useState(w.appDir);
  const [extract, setExtract] = useState(true);
  const [stripTop, setStripTop] = useState(true);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const invalidate = useInvalidateWebsites();
  const destCheck = appDirSchema.safeParse(dest);
  const destError = destCheck.success ? undefined : destCheck.error.issues[0]?.message;

  const update = (i: number, patch: Partial<Row>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  const start = async (files: File[]) => {
    if (!files.length || busy || destError) return;
    const base = rows.length;
    setRows((r) => [...r, ...files.map((f) => ({ name: f.name, size: f.size, state: 'pending' as const, pct: 0 }))]);
    setBusy(true);
    for (const [k, file] of files.entries()) {
      const i = base + k;
      update(i, { state: 'uploading' });
      try {
        const res = await uploadFile(w.id, file, { path: dest.trim(), extract, stripTop }, (pct) => update(i, { pct }));
        update(i, {
          state: 'done',
          pct: 100,
          message: res.extracted ? `${res.files} dosya açıldı (${formatBytes(res.bytes)}) → ${res.dest}` : `Kaydedildi → ${res.dest}/${file.name}`,
        });
      } catch (err) {
        update(i, { state: 'error', message: errorMessage(err) });
      }
    }
    setBusy(false);
    invalidate();
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="space-y-1">
            <CardTitle>Dosya yükle</CardTitle>
            <CardDescription>
              ZIP arşivleri hedef dizine otomatik açılır; aynı adlı dosyaların üzerine yazılır. Dosyalar site kullanıcısına ait olur.
              {w.git && ' Bu site Git ile dağıtılıyor: yüklenen dosyalar bir sonraki dağıtımda depodaki sürümle değişebilir.'}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="dest">Hedef dizin</Label>
              <div className="flex items-center rounded-md border bg-background focus-within:ring-2 focus-within:ring-ring/40">
                <span className="shrink-0 whitespace-nowrap pl-2.5 font-mono text-xs text-muted-foreground">{w.site.rootPath}/</span>
                <Input id="dest" className="border-0 font-mono focus-visible:ring-0" value={dest} onChange={(e) => setDest(e.target.value)} aria-invalid={!!destError} />
              </div>
              {destError ? <FieldError message={destError} /> : <FieldHint>Varsayılan: proje dizini. Yoksa oluşturulur.</FieldHint>}
            </div>
            <div className="space-y-2 pt-6">
              <label className="flex items-start gap-2 text-[13px]">
                <Checkbox className="mt-0.5" checked={extract} onChange={(e) => setExtract(e.target.checked)} />
                <span>ZIP dosyalarını aç</span>
              </label>
              <label className="flex items-start gap-2 text-[13px]">
                <Checkbox className="mt-0.5" checked={stripTop} disabled={!extract} onChange={(e) => setStripTop(e.target.checked)} />
                <span>
                  Tek üst klasörü atla
                  <span className="block text-xs text-muted-foreground">ZIP içinde her şey tek bir klasördeyse (ör. proje-main/) içeriği doğrudan hedefe açılır.</span>
                </span>
              </label>
            </div>
          </div>

          <div
            role="button"
            tabIndex={0}
            onClick={() => inputRef.current?.click()}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              void start(Array.from(e.dataTransfer.files));
            }}
            className={cn(
              'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed px-6 py-10 text-center transition-colors',
              drag ? 'border-foreground/50 bg-muted' : 'hover:bg-muted/50',
              (busy || destError) && 'pointer-events-none opacity-60',
            )}
          >
            <UploadCloud className="size-6 text-muted-foreground" />
            <div className="text-[13px] font-medium">{busy ? 'Yükleniyor…' : 'Dosyaları sürükleyin veya seçmek için tıklayın'}</div>
            <div className="text-xs text-muted-foreground">ZIP arşivi veya tek tek dosyalar</div>
            <input ref={inputRef} type="file" multiple className="hidden" onChange={(e) => void start(Array.from(e.target.files ?? []))} />
          </div>

          {rows.length > 0 && (
            <ul className="divide-y rounded-md border">
              {rows.map((r, i) => (
                <li key={i} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                  {r.state === 'done' ? (
                    <CheckCircle2 className="size-4 shrink-0 text-success" />
                  ) : r.state === 'error' ? (
                    <XCircle className="size-4 shrink-0 text-danger" />
                  ) : (
                    <FileArchive className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between gap-2">
                      <span className="truncate font-medium">{r.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(r.size)}</span>
                    </div>
                    {r.state === 'uploading' && (
                      <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
                        <div className="h-full bg-primary transition-[width]" style={{ width: `${r.pct}%` }} />
                      </div>
                    )}
                    {r.state === 'uploading' && r.pct === 100 && <div className="text-xs text-muted-foreground">Sunucuda işleniyor…</div>}
                    {r.message && <div className={cn('text-xs', r.state === 'error' ? 'text-danger' : 'text-muted-foreground')}>{r.message}</div>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {rows.length > 0 && !busy && (
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => setRows([])}>
                Listeyi temizle
              </Button>
            </div>
          )}
          {w.application && (
            <p className="text-xs text-muted-foreground">
              Yükleme sonrası bağımlılıkları kurmak ve uygulamayı yeniden başlatmak için sağ üstteki <span className="font-medium text-foreground">Dağıt</span> düğmesini kullanın.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
