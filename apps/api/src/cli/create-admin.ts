/**
 * İlk yönetici hesabını oluşturur veya parolasını sıfırlar.
 *
 *   Etkileşimli:  node dist/cli/create-admin.js
 *   Script ile:   printf '%s' "$PASS" | node dist/cli/create-admin.js --username admin --password-stdin
 *   Sıfırlama:    node dist/cli/create-admin.js --username admin --reset
 */
import { PrismaClient } from '@prisma/client';
import { createInterface } from 'node:readline';
import { loadDotEnv } from '../config/load-env';
import { PasswordService, passwordPolicy } from '../auth/password.service';

const usernameRe = /^[a-z][a-z0-9_.-]{2,31}$/;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

function prompt(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
      out._writeToOutput = (s: string) => {
        if (s.includes(question)) out.output.write(s);
        else if (!/[\r\n]/.test(s)) out.output.write('*');
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main(): Promise<void> {
  loadDotEnv();
  const prisma = new PrismaClient();
  const passwords = new PasswordService();
  try {
    const username = (arg('username') ?? (await prompt('Yönetici kullanıcı adı [admin]: '))).trim() || 'admin';
    if (!usernameRe.test(username)) {
      throw new Error('Kullanıcı adı 3-32 karakter, küçük harfle başlamalı; yalnızca a-z 0-9 _ . - içerebilir.');
    }
    const reset = flag('reset');
    const existingCount = await prisma.user.count();
    const existing = await prisma.user.findUnique({ where: { username } });
    if (!reset && existingCount > 0) {
      throw new Error('Zaten bir yönetici hesabı var. Parolayı sıfırlamak için --reset kullanın.');
    }
    if (reset && !existing) throw new Error(`"${username}" kullanıcısı bulunamadı.`);

    let password: string;
    if (flag('password-stdin')) {
      password = await readStdin();
    } else {
      password = await prompt('Parola (en az 12 karakter, harf + rakam): ', true);
      const again = await prompt('Parola (tekrar): ', true);
      if (password !== again) throw new Error('Parolalar eşleşmiyor.');
    }
    const policy = passwordPolicy.safeParse(password);
    if (!policy.success) throw new Error(policy.error.issues[0]?.message ?? 'Parola politikaya uymuyor.');

    const passwordHash = await passwords.hash(password);
    if (reset && existing) {
      await prisma.$transaction([
        prisma.user.update({
          where: { id: existing.id },
          data: { passwordHash, passwordChangedAt: new Date(), failedLoginCount: 0, lockedUntil: null },
        }),
        prisma.session.deleteMany({ where: { userId: existing.id } }),
        prisma.auditLog.create({ data: { action: 'auth.password.reset-cli', status: 'SUCCESS', userId: existing.id, username } }),
      ]);
      console.log(`✔ "${username}" parolası sıfırlandı, tüm oturumlar kapatıldı.`);
    } else {
      const user = await prisma.user.create({ data: { username, passwordHash } });
      await prisma.auditLog.create({ data: { action: 'auth.admin.create-cli', status: 'SUCCESS', userId: user.id, username } });
      console.log(`✔ Yönetici hesabı oluşturuldu: ${username}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: Error) => {
  console.error(`✖ ${err.message}`);
  process.exit(1);
});
