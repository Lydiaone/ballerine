import { ApiKeyRepository } from './api-key.repository';

import { Injectable } from '@nestjs/common';
import { ApiKey } from '@prisma/client';
import { hashKey, generateHashedKey, KEY_MIN_LENGTH } from './utils';

@Injectable()
export class ApiKeyService {
  constructor(private readonly apiKeyRepository: ApiKeyRepository) {}

  async createHashedApiKey(
    customerId: string,
    options?: { key?: string; expiresInDays?: number; salt?: string },
  ): Promise<ApiKey> {
    const { hashedKey, validUntil } = await generateHashedKey(options);

    const dbApiKey = await this.apiKeyRepository.create({
      data: {
        customerId,
        hashedKey,
        validUntil,
      },
    });

    return dbApiKey;
  }

  async find(apiKey: string) {
    // Shorter than any API key, so not one. Hashing it throws, and every request passes here
    // with whatever its Authorization header holds: a damaged link token would get a 500.
    if (apiKey.length < KEY_MIN_LENGTH) return null;

    const hashedKey = await hashKey(apiKey);

    return await this.apiKeyRepository.findUnscoped(hashedKey);
  }

  async deleteApiKey(hashedKey: string) {
    return await this.apiKeyRepository.deleteUnscoped(hashedKey);
  }
}
