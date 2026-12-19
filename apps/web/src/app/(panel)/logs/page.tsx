import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LogsView } from '@/features/logs/logs-view';

export const metadata: Metadata = { title: 'Loglar' };

export default function Page() {
  return (
    <Suspense>
      <LogsView />
    </Suspense>
  );
}
