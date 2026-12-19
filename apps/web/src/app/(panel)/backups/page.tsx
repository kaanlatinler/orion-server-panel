import type { Metadata } from 'next';
import { Suspense } from 'react';
import { BackupsView } from '@/features/backups/backups-view';

export const metadata: Metadata = { title: 'Yedekler' };

export default function Page() {
  return (
    <Suspense>
      <BackupsView />
    </Suspense>
  );
}
