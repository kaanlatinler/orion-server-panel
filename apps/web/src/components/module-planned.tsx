import { CheckCircle2, Circle } from 'lucide-react';
import { navItem } from '@/lib/navigation';
import { PageContainer, PageHeader } from './page-header';
import { Card } from './ui/card';

const PHASES: Record<number, string> = {
  1: 'Altyapı',
  2: 'Domain yönetimi',
  3: 'Website yönetimi',
  4: 'Yönetim araçları',
  5: 'Yedekleme ve güvenlik',
  6: 'Production',
};

/**
 * Henüz geliştirilmemiş modüller için dürüst durum ekranı.
 * Sahte buton veya örnek veri göstermez; modülün hangi fazda geleceğini ve kapsamını anlatır.
 */
export function ModulePlanned({ href, scope }: { href: string; scope: string[] }) {
  const item = navItem(href);
  const Icon = item.icon;
  const phase = item.phase ?? 1;
  return (
    <PageContainer>
      <PageHeader title={item.label} description={item.description} />
      <Card className="overflow-hidden">
        <div className="grid gap-0 md:grid-cols-[1fr_280px]">
          <div className="p-6">
            <div className="mb-4 flex size-10 items-center justify-center rounded-lg border bg-surface-2">
              <Icon className="size-5 text-muted-foreground" />
            </div>
            <h2 className="text-sm font-medium">Bu modül Faz {phase} kapsamında geliştirilecek</h2>
            <p className="mt-1 max-w-lg text-[13px] text-muted-foreground">
              Panel aşamalı olarak geliştiriliyor; her faz test edilip doğrulandıktan sonra bir sonrakine geçiliyor. Bu ekran, modül
              gerçek sunucu işlemleriyle hazır olduğunda etkinleşecek.
            </p>
            <ul className="mt-5 space-y-2">
              {scope.map((s) => (
                <li key={s} className="flex items-start gap-2 text-[13px]">
                  <Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" />
                  {s}
                </li>
              ))}
            </ul>
          </div>
          <div className="border-t bg-surface-2 p-6 md:border-l md:border-t-0">
            <div className="mb-3 text-xs font-medium text-muted-foreground">Yol haritası</div>
            <ol className="space-y-2.5">
              {Object.entries(PHASES).map(([n, label]) => {
                const num = Number(n);
                const done = num === 1;
                const current = num === phase;
                return (
                  <li key={n} className="flex items-center gap-2 text-[13px]">
                    {done ? (
                      <CheckCircle2 className="size-4 text-success" />
                    ) : (
                      <span
                        className={`flex size-4 items-center justify-center rounded-full border font-mono text-[9px] ${current ? 'border-foreground text-foreground' : 'text-muted-foreground'}`}
                      >
                        {n}
                      </span>
                    )}
                    <span className={current ? 'font-medium' : done ? 'text-muted-foreground' : 'text-muted-foreground'}>{label}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      </Card>
    </PageContainer>
  );
}
