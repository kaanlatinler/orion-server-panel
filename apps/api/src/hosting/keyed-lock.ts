import { Injectable } from '@nestjs/common';
import { AppError } from '../common/app-error';

/**
 * Aynı site üzerinde eşzamanlı işlemleri engeller (ör. iki sekmeden aynı anda SSL oluşturma).
 * Tek API süreci çalıştığı için bellek içi kilit yeterlidir.
 */
@Injectable()
export class KeyedLock {
  private readonly busy = new Set<string>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(key)) {
      throw new AppError('CONFLICT', `${key} üzerinde başka bir işlem sürüyor. Bitmesini bekleyip tekrar deneyin.`);
    }
    this.busy.add(key);
    try {
      return await fn();
    } finally {
      this.busy.delete(key);
    }
  }
}
