'use client';
import { useMutation } from '@tanstack/react-query';
import { Power } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldError, Label } from '@/components/ui/label';
import { api, errorMessage } from '@/lib/api';

/** Sunucuyu yeniden başlatma onayı: sunucu adının yazılması + (gerekirse) parola doğrulaması. */
export function RebootDialog({ hostname, open, onOpenChange }: { hostname: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [confirm, setConfirm] = useState('');
  const mutation = useMutation({
    mutationFn: () => api<{ scheduledAt: string }>('/system/reboot', { method: 'POST', body: { confirm, delaySeconds: 5 } }),
    onSuccess: () => {
      toast.success('Sunucu 5 saniye içinde yeniden başlatılacak. Panel kısa süre erişilemez olacak.');
      onOpenChange(false);
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setConfirm('');
          mutation.reset();
        }
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
        >
          <DialogHeader>
            <div className="mb-2 flex size-8 items-center justify-center rounded-md border border-danger/30 bg-danger/10">
              <Power className="size-4 text-danger" />
            </div>
            <DialogTitle>Sunucuyu yeniden başlat</DialogTitle>
            <DialogDescription>
              Tüm web siteleri, veritabanları ve uygulamalar birkaç dakika boyunca erişilemez olacak. Bu işlem geri alınamaz.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-1.5">
              <Label htmlFor="reboot-confirm">
                Onaylamak için sunucu adını yazın: <span className="font-mono font-semibold">{hostname}</span>
              </Label>
              <Input id="reboot-confirm" autoComplete="off" spellCheck={false} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              <FieldError message={mutation.error ? errorMessage(mutation.error) : undefined} />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Vazgeç
            </Button>
            <Button type="submit" variant="danger" disabled={confirm.trim() !== hostname} loading={mutation.isPending}>
              Yeniden başlat
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
