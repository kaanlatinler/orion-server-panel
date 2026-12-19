import { dropEmpty, fileQuerySchema, journalQuerySchema } from './log-query';

describe('log sorgusu doğrulama', () => {
  it('boş alanları yok sayar ve tarihi ISO biçimine çevirir', () => {
    const q = journalQuerySchema.parse(dropEmpty({ lines: '200', grep: '', since: '2026-12-19T10:00:00+03:00' }));
    expect(q).toEqual({ lines: 200, since: '2026-12-19T07:00:00Z' });
  });

  it('geçersiz cursor, seviye ve bilinmeyen alanları reddeder', () => {
    expect(journalQuerySchema.safeParse({ cursor: 's=1; rm -rf /' }).success).toBe(false);
    expect(journalQuerySchema.safeParse({ minLevel: 'fatal' }).success).toBe(false);
    expect(fileQuerySchema.safeParse({ path: '/etc/passwd' }).success).toBe(false);
    expect(fileQuerySchema.safeParse({ lines: '99999' }).success).toBe(false);
  });

  it('dosya konumunu sayıya çevirir', () => {
    expect(fileQuerySchema.parse({ offset: '446', inode: '852963' })).toMatchObject({ offset: 446, inode: 852963, lines: 500 });
  });
});
