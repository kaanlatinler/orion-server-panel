import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { parseBody } from '../common/zod';
import { PrismaService } from '../prisma/prisma.service';
import { SettingKey, settingSchemas, SettingValue } from './settings.schema';

const CACHE_TTL_MS = 10_000;

@Injectable()
export class SettingsService {
  private cache = new Map<SettingKey, { value: unknown; at: number }>();

  constructor(private readonly prisma: PrismaService) {}

  async get<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value as SettingValue<K>;

    const row = await this.prisma.setting.findUnique({ where: { key } });
    const parsed = settingSchemas[key].safeParse(row?.value ?? undefined);
    // Bozuk/eksik değer: şema varsayılanına düş.
    const value = (parsed.success ? parsed.data : settingSchemas[key].parse(undefined)) as SettingValue<K>;
    this.cache.set(key, { value, at: Date.now() });
    return value;
  }

  async set<K extends SettingKey>(key: K, input: unknown): Promise<SettingValue<K>> {
    const value = parseBody(settingSchemas[key], input) as SettingValue<K>;
    const json = value as unknown as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key }, create: { key, value: json }, update: { value: json } });
    this.cache.set(key, { value, at: Date.now() });
    return value;
  }
}
