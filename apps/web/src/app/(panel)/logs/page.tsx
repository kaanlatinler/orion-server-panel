import type { Metadata } from 'next';
import { AuditLogView } from '@/features/settings/audit-log-view';

export const metadata: Metadata = { title: 'Loglar' };

export default function Page() {
  return <AuditLogView />;
}
