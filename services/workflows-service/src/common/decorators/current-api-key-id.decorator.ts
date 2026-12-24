import type { AuthenticatedEntity } from '@/types';
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * The id of the API key a request came with: of its row, which names the key without being it.
 * Nothing for a request that was let in another way.
 */
export const getApiKeyId = (user: unknown) => {
  const { apiKeyId } = (user ?? {}) as Partial<AuthenticatedEntity>;

  return typeof apiKeyId === 'string' && apiKeyId ? apiKeyId : undefined;
};

export const CurrentApiKeyId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined =>
    getApiKeyId(ctx.switchToHttp().getRequest().user),
);
