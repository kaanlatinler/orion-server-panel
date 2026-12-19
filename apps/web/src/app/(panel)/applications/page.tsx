import type { Metadata } from 'next';
import { ApplicationsView } from '@/features/websites/applications-view';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/applications').label };

export default function Page() {
  return <ApplicationsView />;
}
