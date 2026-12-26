'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/api';

/** Sunucuyu değiştiren işlem: sonucu bildirir ve ilgili sorguları (başarı veya hata) tazeler. */
export function useAction<V = void, R = unknown>(fn: (v: V) => Promise<R>, success: string | ((r: R, v: V) => string) | null, invalidate: string[]) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, v) => {
      if (success) toast.success(typeof success === 'function' ? success(r, v) : success);
    },
    onError: (err) => toast.error(errorMessage(err), { duration: 12_000 }),
    onSettled: () => {
      for (const key of invalidate) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
}
