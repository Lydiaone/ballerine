import { Customer } from '@prisma/client';

declare global {
  // eslint-disable-next-line no-var
  var __rootdir__: string;

  namespace Express {
    interface User {
      user?: Partial<User>;
      customer?: Partial<Customer>;
      type: 'user' | 'customer' | 'admin';
      projectIds: string[] | null;
      /** For a customer: the id of the API key the request came with. */
      apiKeyId?: string;
    }

    interface Request {
      id: string;
      startTime: number;
    }
  }

  interface BigInt {
    toJSON(): string;
  }
}

export {};
