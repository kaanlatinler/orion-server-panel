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
  app.useBodyParser('json', { limit: '1mb' });
  const config = app.get<AppConfig>(APP_CONFIG);
  configureApp(app, config);
  app.enableShutdownHooks();
  await app.listen(config.port, config.host);
  Logger.log(`Orion API dinleniyor: http://${config.host}:${config.port}/api/v1 (${config.env})`, 'Bootstrap');
}

bootstrap().catch((err: Error) => {
  // eslint-disable-next-line no-console
  console.error(err.message);
  process.exit(1);
});
