'use client';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import { useState } from 'react';
import { Toaster } from 'sonner';
import { ApiError } from '@/lib/api';
import { TooltipProvider } from './ui/tooltip';
import { ReauthProvider } from './reauth-dialog';

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache(),
        defaultOptions: {
          queries: {
            refetchOnWindowFocus: false,
            // Yalnızca ağ hatası ve geçici erişilemezlikte (503) yeniden dene; anlamlı hatalar hemen gösterilsin.
            retry: (count, err) => err instanceof ApiError && (err.status === 0 || err.status === 503) && count < 2,
          },
        },
      }),
  );
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ReauthProvider>{children}</ReauthProvider>
        </TooltipProvider>
        <Toaster position="bottom-right" richColors closeButton toastOptions={{ className: 'text-[13px]' }} />
      </QueryClientProvider>
    </ThemeProvider>
  );
}
