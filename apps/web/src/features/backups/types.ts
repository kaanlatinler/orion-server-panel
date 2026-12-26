import type { ArchiveCheck, ConfigPart, DbEngineName } from '@/lib/types';

export type JobState = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
export type BackupKind = 'FILES' | 'DATABASE' | 'CONFIG';

export interface BackupItem {
  id: string;
  kind: BackupKind;
  target: string;
  displayTarget: string;
  engine: DbEngineName | null;
  sourcePath: string | null;
  siteKind: 'domain' | 'subdomain' | 'external' | 'path' | null;
  trigger: 'MANUAL' | 'SCHEDULED' | 'PRE_RESTORE' | 'PRE_DELETE';
  note: string | null;
  status: JobState;
  error: string | null;
  sizeBytes: number | null;
  createdAt: string;
  finishedAt: string | null;
  restoredAt: string | null;
}

export interface RestoreItem {
  id: string;
  backupId: string | null;
  target: string;
  sourceFile: string | null;
  status: JobState;
  message: string | null;
  username: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface BackupList {
  items: BackupItem[];
  totalBytes: number;
  restores: RestoreItem[];
}

export interface BackupTargets {
  sites: { siteKind: 'domain' | 'subdomain'; siteId: string; hostname: string; displayName: string }[];
  external: { hostname: string; path: string; displayName: string }[];
  databases: { engine: DbEngineName; name: string }[];
  configParts: ConfigPart[];
}

export interface RestoreCheck {
  ok: boolean;
  check: ArchiveCheck;
  targetExists: boolean;
  problems: string[];
  notes: string[];
}
