'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldError, Label } from '@/components/ui/label';
import { api, errorMessage } from '@/lib/api';

const schema = z.object({
  username: z.string().trim().min(1, 'Kullanıcı adı gerekli.'),
  password: z.string().min(1, 'Parola gerekli.'),
});
type FormValues = z.infer<typeof schema>;

/** Açık yönlendirme saldırılarını önlemek için yalnızca uygulama içi yollar kabul edilir. */
function safeNext(next: string | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || next.startsWith('/login')) return '/';
  return next;
}

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const [formError, setFormError] = useState<string>();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { username: '', password: '' } });

  const onSubmit = async (values: FormValues) => {
    setFormError(undefined);
    try {
      await api('/auth/login', { method: 'POST', body: values });
      qc.clear();
      router.replace(safeNext(params.get('next')));
      router.refresh();
    } catch (err) {
      setFormError(errorMessage(err));
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      {formError && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-[13px] text-danger">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          {formError}
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="username">Kullanıcı adı</Label>
        <Input id="username" autoComplete="username" autoFocus aria-invalid={!!errors.username} {...register('username')} />
        <FieldError message={errors.username?.message} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">Parola</Label>
        <Input id="password" type="password" autoComplete="current-password" aria-invalid={!!errors.password} {...register('password')} />
        <FieldError message={errors.password?.message} />
      </div>
      <Button type="submit" className="w-full" size="lg" loading={isSubmitting}>
        Giriş yap
      </Button>
    </form>
  );
}
