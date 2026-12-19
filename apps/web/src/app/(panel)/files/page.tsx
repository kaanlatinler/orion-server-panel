import type { Metadata } from 'next';
import { Suspense } from 'react';
import { FileManager } from '@/features/files/file-manager';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/files').label };

export default function Page() {
  return (
    <Suspense>
      <FileManager />
    </Suspense>
  );
}
