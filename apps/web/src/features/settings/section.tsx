import { Card } from '@/components/ui/card';

/** Ayar bölümü: solda başlık ve açıklama, sağda içerik. */
export function SettingsSection({ title, description, children, footer }: { title: string; description: string; children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <Card className="mb-4 overflow-hidden">
      <div className="border-b px-5 py-4">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="mt-0.5 text-[13px] text-muted-foreground">{description}</p>
      </div>
      <div className="px-5 py-4">{children}</div>
      {footer && <div className="flex items-center justify-end gap-2 border-t bg-surface-2 px-5 py-3">{footer}</div>}
    </Card>
  );
}
