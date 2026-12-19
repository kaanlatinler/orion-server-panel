'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { PanelSettings } from '@/lib/types';

export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => api<PanelSettings>('/settings') });
}
