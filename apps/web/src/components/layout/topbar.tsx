'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut, Menu, Monitor, Moon, Settings, Sun } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import { useMe } from '@/hooks/use-me';
import { api, errorMessage } from '@/lib/api';
import type { AgentStatus } from '@/lib/types';
import { StatusDot } from '../ui/badge';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Tooltip } from '../ui/tooltip';

function AgentIndicator() {
  const { data, isLoading } = useQuery({
    queryKey: ['agent-status'],
    queryFn: () => api<AgentStatus>('/system/agent'),
    refetchInterval: 30_000,
  });
  if (isLoading || !data) return null;
  return (
    <Tooltip content={data.connected ? `Orion Agent ${data.version ?? ''} bağlı` : (data.message ?? 'Agent bağlı değil')}>
      <div className="flex h-7 items-center gap-2 rounded-md border px-2 text-xs text-muted-foreground">
        <StatusDot tone={data.connected ? 'success' : 'danger'} pulse={!data.connected} />
        {data.connected ? 'Agent bağlı' : 'Agent bağlı değil'}
      </div>
    </Tooltip>
  );
}

function ThemeMenu() {
  const { theme, setTheme } = useTheme();
  const options = [
    { value: 'light', label: 'Açık', icon: Sun },
    { value: 'dark', label: 'Koyu', icon: Moon },
    { value: 'system', label: 'Sistem', icon: Monitor },
  ] as const;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Tema">
          <Sun className="dark:hidden" />
          <Moon className="hidden dark:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-36">
        {options.map((o) => (
          <DropdownMenuItem key={o.value} onSelect={() => setTheme(o.value)} className={theme === o.value ? 'font-medium' : ''}>
            <o.icon />
            {o.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Topbar({ onMenu }: { onMenu: () => void }) {
  const { data: me } = useMe();
  const router = useRouter();
  const qc = useQueryClient();

  const logout = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (err) {
      toast.error(errorMessage(err));
    }
    qc.clear();
    router.replace('/login');
  };

  const initials = (me?.user.displayName ?? me?.user.username ?? '?').slice(0, 2).toUpperCase();

  return (
    <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b bg-background/85 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <Button variant="ghost" size="icon" className="lg:hidden" onClick={onMenu} aria-label="Menüyü aç">
        <Menu />
      </Button>
      <div className="flex-1" />
      <AgentIndicator />
      <ThemeMenu />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            className="flex size-7 items-center justify-center rounded-full border bg-surface-2 text-[11px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
            aria-label="Hesap menüsü"
          >
            {initials}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>
            <div className="text-[13px] font-medium text-foreground">{me?.user.displayName ?? me?.user.username}</div>
            <div>Yönetici</div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href="/settings">
              <Settings />
              Ayarlar
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={logout}>
            <LogOut />
            Çıkış yap
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
