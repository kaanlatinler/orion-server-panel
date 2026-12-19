import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** Geliştirme kolaylığı: çalışma dizininde .env varsa yükle. Production'da systemd EnvironmentFile kullanılır. */
export function loadDotEnv(): void {
  const file = resolve(process.cwd(), '.env');
  if (existsSync(file) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(file);
  }
}
