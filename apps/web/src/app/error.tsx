'use client';
import { AlertTriangle } from 'lucide-react';
import { EmptyState } from '@/components/states';
import { Button } from '@/components/ui/button';

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <EmptyState
      className="py-32"
      icon={AlertTriangle}
      title="Bir şeyler ters gitti"
      description={error.digest ? `Hata kodu: ${error.digest}` : 'Beklenmeyen bir arayüz hatası oluştu.'}
      action={<Button onClick={reset}>Tekrar dene</Button>}
    />
  );
}
