'use client';
import { useSubdomain } from './queries';
import { SiteDetail } from './site-detail';

export function SubdomainDetailView({ id }: { id: string }) {
  const q = useSubdomain(id);
  return <SiteDetail kind="subdomain" query={q} back={{ href: '/subdomains', label: 'Alt alan adları' }} />;
}
