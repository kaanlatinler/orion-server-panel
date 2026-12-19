import type { Metadata } from 'next';
import { DatabasesView } from '@/features/databases/databases-view';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/databases').label };

export default function Page() {
  return <DatabasesView />;
}
