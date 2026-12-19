import { MulterModule } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { diskStorage } from 'multer';
import { APP_CONFIG, type AppConfig } from '../config/config';

/**
 * Yüklenen dosyalar UPLOAD_DIR altına rastgele adla yazılır; orijinal ad diske hiç yazılmaz.
 * Agent dosyayı buradan alıp site kullanıcısı adına yerleştirir ve siler.
 */
export const UploadMulterModule = MulterModule.registerAsync({
  inject: [APP_CONFIG],
  useFactory: (config: AppConfig) => {
    mkdirSync(config.upload.dir, { recursive: true, mode: 0o700 });
    return {
      storage: diskStorage({
        destination: config.upload.dir,
        filename: (_req, _file, cb) => cb(null, `up-${Date.now()}-${randomBytes(12).toString('hex')}`),
      }),
      limits: { fileSize: config.upload.maxBytes, files: 1, fields: 10 },
    };
  },
});
