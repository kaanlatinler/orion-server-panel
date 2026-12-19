'use client';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { Button } from './ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { FieldError, Label } from './ui/label';

/**
 * Kritik işlemler için onay penceresi. `confirmText` verilirse kullanıcının bu metni yazması gerekir.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  confirmText,
  danger = true,
  loading,
  error,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  confirmText?: string;
  danger?: boolean;
  loading?: boolean;
  error?: string;
  onConfirm: () => void;
  children?: React.ReactNode;
}) {
  const [typed, setTyped] = useState('');
  const ready = !confirmText || typed.trim() === confirmText;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setTyped('');
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) onConfirm();
          }}
        >
          <DialogHeader>
            {danger && (
              <div className="mb-2 flex size-8 items-center justify-center rounded-md border border-danger/30 bg-danger/10">
                <AlertTriangle className="size-4 text-danger" />
              </div>
            )}
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription asChild>
              <div>{description}</div>
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {children}
            {confirmText && (
              <div className="space-y-1.5">
                <Label htmlFor="confirm-text">
                  Onaylamak için <span className="font-mono font-semibold">{confirmText}</span> yazın
                </Label>
                <Input id="confirm-text" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
              </div>
            )}
            <FieldError message={error} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Vazgeç
            </Button>
            <Button type="submit" variant={danger ? 'danger' : 'default'} disabled={!ready} loading={loading}>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
