'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldHint, Label } from '@/components/ui/label';
import { Select } from '@/components/ui/switch';
import { useAction } from '@/hooks/use-action';
import { api, errorMessage } from '@/lib/api';
import type { BackupTargets } from './types';

type Type = 'site' | 'database' | 'config' | 'path';
const TYPES: [Type, string][] = [
  ['site', 'Site'],
  ['database', 'Veritabanı'],
  ['config', 'Yapılandırma'],
  ['path', 'Klasör'],
];

/** `preset`: "external:<hostname>" veya "database:<motor>:<ad>". */
export function CreateBackupDialog({ preset, onClose }: { preset?: string; onClose: () => void }) {
  const targets = useQuery({ queryKey: ['backup-targets'], queryFn: () => api<BackupTargets>('/backups/targets') });
  const [type, setType] = useState<Type>(preset?.startsWith('database:') ? 'database' : 'site');
  const [target, setTarget] = useState(preset ?? '');
  const [path, setPath] = useState('');
  const [note, setNote] = useState('');
  const t = targets.data;
  const options =
    type === 'site'
      ? [
          ...(t?.sites ?? []).map((s) => ({ value: `site:${s.siteKind}:${s.siteId}`, label: s.displayName })),
          ...(t?.external ?? []).map((s) => ({ value: `external:${s.hostname}`, label: `${s.displayName} (${s.path})` })),
        ]
      : (t?.databases ?? []).map((d) => ({ value: `database:${d.engine}:${d.name}`, label: d.engine === 'postgres' ? `${d.name} (PostgreSQL)` : d.name }));
  const value = options.some((o) => o.value === target) ? target : (options[0]?.value ?? '');
  const ready = type === 'config' || (type === 'path' ? path.trim().startsWith('/') : !!value);

  const create = useAction(
    () => {
      const extra = { note: note.trim() || undefined };
      let body: Record<string, unknown>;
      if (type === 'config') body = { type };
      else if (type === 'path') body = { type, path: path.trim() };
      else {
        const [kind, a, ...rest] = value.split(':');
        if (kind === 'site') body = { type: 'site', siteKind: a, siteId: rest[0] };
        else if (kind === 'external') body = { type: 'external', hostname: a };
        else body = { type: 'database', engine: a, name: rest.join(':') };
      }
      return api('/backups', { method: 'POST', body: { ...body, ...extra } });
    },
    'Yedekleme başladı.',
    ['backups'],
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) create.mutate(undefined, { onSuccess: onClose });
          }}
        >
          <DialogHeader>
            <DialogTitle>Yedek al</DialogTitle>
            <DialogDescription>Yedek arka planda alınır; bu sırada panelde çalışmaya devam edebilirsiniz.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="flex w-fit rounded-md border p-0.5 text-xs">
              {TYPES.map(([k, label]) => (
                <button key={k} type="button" onClick={() => setType(k)} className={`rounded px-2.5 py-1 transition-colors ${type === k ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                  {label}
                </button>
              ))}
            </div>
            {targets.isError && <p className="text-xs text-danger">{errorMessage(targets.error)}</p>}
            {(type === 'site' || type === 'database') && (
              <div className="space-y-1.5">
                <Label htmlFor="b-target">{type === 'site' ? 'Site' : 'Veritabanı'}</Label>
                <Select id="b-target" value={value} onChange={(e) => setTarget(e.target.value)} disabled={!options.length}>
                  {targets.isPending && <option>Yükleniyor…</option>}
                  {options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
                {t && !options.length && <FieldHint>{type === 'site' ? 'Sunucuda yedeklenebilecek site bulunamadı.' : 'Sunucuda veritabanı bulunamadı.'}</FieldHint>}
                {type === 'site' && <FieldHint>Yalnızca site dosyaları yedeklenir; sitenin veritabanını ayrıca seçin.</FieldHint>}
              </div>
            )}
            {type === 'path' && (
              <div className="space-y-1.5">
                <Label htmlFor="b-path">Klasör yolu</Label>
                <Input id="b-path" className="font-mono" placeholder="/opt/uygulama" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
              </div>
            )}
            {type === 'config' && (
              <div className="space-y-2">
                <ul className="grid grid-cols-2 gap-1 rounded-md border p-3 text-[13px]">
                  {(t?.configParts ?? []).filter((p) => p.present).map((p) => (
                    <li key={p.name}>{p.label}</li>
                  ))}
                </ul>
                <FieldHint>Bu yedek SSL özel anahtarlarını da içerir. İndirirseniz güvenli bir yerde saklayın.</FieldHint>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="b-note">Not (isteğe bağlı)</Label>
              <Input id="b-note" maxLength={255} placeholder="Örn. güncelleme öncesi" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              Vazgeç
            </Button>
            <Button type="submit" disabled={!ready} loading={create.isPending}>
              Yedeklemeyi başlat
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
