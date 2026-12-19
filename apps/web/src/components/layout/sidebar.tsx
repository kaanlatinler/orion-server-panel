'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { NAVIGATION } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { OrionMark } from './orion-mark';

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));

  return (
    <aside className="flex h-full w-60 flex-col border-r bg-sidebar">
      <div className="flex h-12 items-center gap-2.5 border-b px-4">
        <OrionMark className="size-5 text-foreground" />
        <span className="text-[13px] font-semibold tracking-tight">Orion</span>
        <span className="text-[13px] text-muted-foreground">Server Panel</span>
      </div>
      <nav className="flex-1 overflow-y-auto px-2 py-3" aria-label="Ana menü">
        {NAVIGATION.map((group) => (
          <div key={group.label} className="mb-4 last:mb-0">
            <div className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">{group.label}</div>
            <ul className="space-y-px">
              {group.items.map((item) => {
                const active = isActive(item.href);
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'group flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors',
                        active ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                      )}
                    >
                      <Icon className={cn('size-4 shrink-0', active ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground')} />
                      <span className="flex-1 truncate">{item.label}</span>
                      {item.phase && <span className="font-mono text-[10px] text-muted-foreground/60">F{item.phase}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </aside>
  );
}
