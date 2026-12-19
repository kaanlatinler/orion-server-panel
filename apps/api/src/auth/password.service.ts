import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import { z } from 'zod';

const ARGON_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MiB
  timeCost: 3,
  parallelism: 1,
} satisfies argon2.HashOptions;

/** Parola politikası: en az 12 karakter, en az bir harf ve bir rakam. */
export const passwordPolicy = z
  .string()
  .min(12, 'Parola en az 12 karakter olmalı.')
  .max(128, 'Parola en fazla 128 karakter olabilir.')
  .refine((v) => /[A-Za-zÇĞİÖŞÜçğıöşü]/.test(v) && /\d/.test(v), 'Parola en az bir harf ve bir rakam içermeli.');

@Injectable()
export class PasswordService {
  /** Kullanıcı bulunamadığında da aynı sürede yanıt vermek için kullanılan sahte hash. */
  private dummyHash: Promise<string> | null = null;

  hash(password: string): Promise<string> {
    return argon2.hash(password, { ...ARGON_OPTIONS, raw: false });
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  needsRehash(hash: string): boolean {
    return argon2.needsRehash(hash, ARGON_OPTIONS);
  }

  async burnTime(password: string): Promise<void> {
    this.dummyHash ??= this.hash('orion-dummy-password-for-timing');
    await this.verify(await this.dummyHash, password);
  }
}
