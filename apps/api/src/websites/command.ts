import { AppError } from '../common/app-error';

const FORBIDDEN = /(&&|\|\||[|;<>`]|\$\()/;

/**
 * Komut satırını argümanlara böler (shell kullanılmaz). Tek/çift tırnak desteklenir.
 * Shell operatörleri (&&, |, ;, >, <, `, $( ) reddedilir: her komut ayrı satıra yazılmalıdır.
 */
export function parseCommand(input: string, label = 'Komut'): string[] {
  const line = input.trim();
  if (!line) throw new AppError('VALIDATION_ERROR', `${label} boş olamaz.`);
  if (line.length > 1024) throw new AppError('VALIDATION_ERROR', `${label} çok uzun.`);
  if (/[\x00-\x1f\x7f]/.test(line)) throw new AppError('VALIDATION_ERROR', `${label} kontrol karakteri içeremez.`);
  const args: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && (line[i + 1] === '"' || line[i + 1] === '\\')) cur += line[++i];
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (has || cur) args.push(cur);
      cur = '';
      has = false;
      continue;
    }
    cur += ch;
    has = true;
  }
  if (quote) throw new AppError('VALIDATION_ERROR', `${label}: kapanmamış tırnak.`);
  if (has || cur) args.push(cur);
  // Operatörleri yalnızca tırnak dışındaki parçalarda değil, tüm komutta denetle (kafa karışıklığını önlemek için).
  const unquoted = line.replace(/"[^"]*"|'[^']*'/g, '');
  if (FORBIDDEN.test(unquoted)) {
    throw new AppError('VALIDATION_ERROR', `${label}: &&, |, ;, >, < gibi shell operatörleri desteklenmez. Her komutu ayrı satıra yazın.`);
  }
  if (args.length > 64) throw new AppError('VALIDATION_ERROR', `${label} en fazla 64 parçadan oluşabilir.`);
  return args;
}

/** Her satırı bir komut olarak ayrıştırır; boş satırlar ve # yorumları atlanır. */
export function parseCommandLines(text: string | null | undefined): string[][] {
  if (!text) return [];
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (lines.length > 20) throw new AppError('VALIDATION_ERROR', 'En fazla 20 derleme komutu tanımlanabilir.');
  return lines.map((l, i) => parseCommand(l, `Derleme komutu ${i + 1}`));
}
