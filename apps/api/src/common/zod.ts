import type { z, ZodTypeAny } from 'zod';
import { AppError } from './app-error';

/** Girdiyi şemaya göre doğrular; hata durumunda standart VALIDATION_ERROR fırlatır. */
export function parseBody<S extends ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      'VALIDATION_ERROR',
      result.error.issues[0]?.message ?? 'Geçersiz istek.',
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return result.data as z.output<S>;
}
