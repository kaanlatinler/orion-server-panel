import { parseCommand, parseCommandLines } from './command';

describe('parseCommand', () => {
  it('argümanlara böler ve tırnakları işler', () => {
    expect(parseCommand('npm run build')).toEqual(['npm', 'run', 'build']);
    expect(parseCommand(`gunicorn --bind "127.0.0.1:$PORT" 'app:create_app()'`)).toEqual(['gunicorn', '--bind', '127.0.0.1:$PORT', 'app:create_app()']);
    expect(parseCommand('node  server.js ""')).toEqual(['node', 'server.js', '']);
  });
  it('shell operatörlerini reddeder', () => {
    for (const bad of ['npm ci && npm run build', 'cat x | sh', 'a; rm -rf /', 'echo $(id)', 'a > b', 'x `id`']) {
      expect(() => parseCommand(bad)).toThrow(/shell operatörleri/);
    }
  });
  it('kontrol karakterlerini ve kapanmamış tırnağı reddeder', () => {
    expect(() => parseCommand('node a\nb')).toThrow();
    expect(() => parseCommand('node "a')).toThrow(/tırnak/);
  });
  it('satırları ayrıştırır, yorumları atlar', () => {
    expect(parseCommandLines('# yorum\nnpm run build\n\nphp artisan config:cache')).toEqual([
      ['npm', 'run', 'build'],
      ['php', 'artisan', 'config:cache'],
    ]);
  });
});
