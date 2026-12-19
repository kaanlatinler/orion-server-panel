'use client';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, errorMessage, setReauthHandler } from '@/lib/api';
import { Button } from './ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { FieldError, Label } from './ui/label';

type RequestReauth = () => Promise<boolean>;
const ReauthContext = createContext<RequestReauth>(async () => false);

/** Kritik işlemler REAUTH_REQUIRED döndürdüğünde parola soran global pencere. */
export function ReauthProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const qc = useQueryClient();

  const request = useCallback<RequestReauth>(() => {
    resolver.current?.(false);
    setPassword('');
    setError(undefined);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  useEffect(() => {
    setReauthHandler(request);
    return () => setReauthHandler(null);
  }, [request]);

  const finish = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOpen(false);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return setError('Parola gerekli.');
    setPending(true);
    try {
      await api('/auth/reauth', { method: 'POST', body: { password }, noReauthPrompt: true });
      void qc.invalidateQueries({ queryKey: ['me'] });
      finish(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <ReauthContext.Provider value={request}>
      {children}
      <Dialog open={open} onOpenChange={(o) => !o && finish(false)}>
        <DialogContent>
          <form onSubmit={submit}>
            <DialogHeader>
              <div className="mb-2 flex size-8 items-center justify-center rounded-md border bg-surface-2">
                <KeyRound className="size-4 text-muted-foreground" />
              </div>
              <DialogTitle>Kimliğinizi doğrulayın</DialogTitle>
              <DialogDescription>Bu kritik bir işlem. Devam etmek için parolanızı yeniden girin. Doğrulama 5 dakika geçerlidir.</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-1.5">
                <Label htmlFor="reauth-password">Parola</Label>
                <Input
                  id="reauth-password"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  aria-invalid={!!error}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <FieldError message={error} />
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => finish(false)}>
                Vazgeç
              </Button>
              <Button type="submit" loading={pending}>
                Doğrula
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </ReauthContext.Provider>
  );
}

export const useReauth = () => useContext(ReauthContext);
