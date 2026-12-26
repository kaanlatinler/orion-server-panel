import 'reflect-metadata';
import { loadDotEnv } from './config/load-env';
loadDotEnv();
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { APP_CONFIG, AppConfig } from './config/config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: false,
    bodyParser: true,
  });
  app.useBodyParser('json', { limit: '5mb' });
  const config = app.get<AppConfig>(APP_CONFIG);
  configureApp(app, config);
  app.enableShutdownHooks();
  await app.listen(config.port, config.host);
  Logger.log(`Orion API dinleniyor: http://${config.host}:${config.port}/api/v1 (${config.env})`, 'Bootstrap');
}

// Beklenmeyen hatalar günlüğe yazılır. Yakalanmamış istisnada süreç kapanır ve systemd
// (Restart=always) temiz bir süreçle yeniden başlatır; yarım kalmış bir durumla çalışmaya devam edilmez.
process.on('unhandledRejection', (reason: unknown) => {
  Logger.error(`Yakalanmamış Promise reddi: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`, 'Process');
});
process.on('uncaughtException', (err: Error) => {
  Logger.error(`Yakalanmamış istisna: ${err.stack ?? err.message}`, 'Process');
  process.exit(1);
});

bootstrap().catch((err: Error) => {
  // eslint-disable-next-line no-console
  console.error(err.message);
  process.exit(1);
});
