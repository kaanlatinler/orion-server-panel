import { Compass } from 'lucide-react';
import Link from 'next/link';
import { EmptyState } from '@/components/states';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <EmptyState
      className="py-32"
      icon={Compass}
      title="Sayfa bulunamadı"
      description="Aradığınız sayfa mevcut değil veya taşınmış olabilir."
      action={
        <Button asChild variant="secondary">
          <Link href="/">Dashboard’a dön</Link>
        </Button>
      }
    />
  );
}
