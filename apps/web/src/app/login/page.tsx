import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OrionMark } from '@/components/layout/orion-mark';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Giriş' };

export default function LoginPage() {
  return (
    <div className="relative flex min-h-dvh items-center justify-center px-4">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-[0.35] dark:opacity-[0.25]"
        style={{
          backgroundImage: 'radial-gradient(var(--border-strong) 1px, transparent 1px)',
          backgroundSize: '22px 22px',
          maskImage: 'radial-gradient(ellipse at center, black 30%, transparent 75%)',
        }}
      />
      <div className="relative w-full max-w-[360px] animate-fade-in">
        <div className="mb-6 flex flex-col items-center text-center">
          <OrionMark className="mb-4 size-9 text-foreground" />
          <h1 className="text-lg font-semibold tracking-tight">Orion Server Panel</h1>
          <p className="mt-1 text-[13px] text-muted-foreground">Devam etmek için yönetici hesabınızla giriş yapın.</p>
        </div>
        <div className="rounded-lg border bg-surface p-5 shadow-sm">
          <Suspense>
            <LoginForm />
          </Suspense>
        </div>
        <p className="mt-6 text-center text-xs text-muted-foreground">
          Parolanızı unuttuysanız sunucuda <code className="font-mono">sudo orion-admin --reset</code> komutunu kullanın.
        </p>
      </div>
    </div>
  );
}
