import { IAppLogger, LogPayload } from '@/common/abstract-logger/abstract-logger';
import { Inject, Injectable, LoggerService, OnModuleDestroy } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { setLogger } from '@ballerine/workflow-core';

/** The names of the fields of what came with a log message, and none of their values. */
export const toFieldNames = (data: unknown): LogPayload =>
  typeof data === 'object' && data !== null && !Array.isArray(data)
    ? { fields: Object.keys(data) }
    : {};

@Injectable()
export class AppLoggerService implements LoggerService, OnModuleDestroy {
  constructor(
    @Inject('LOGGER') private readonly logger: IAppLogger,
    private readonly cls: ClsService,
  ) {
    // The workflow engine logs whole cases with its messages, such as the context after every
    // change: every name and document number of a person. Its messages are kept, and of what
    // comes with them only the names of the fields.
    setLogger({
      log: (message: string, data?: unknown) => this.log(message, toFieldNames(data)),
      error: (message: unknown, data?: unknown) => this.error(message, toFieldNames(data)),
      warn: (message: string, data?: unknown) => this.warn(message, toFieldNames(data)),
      debug: (message: string, data?: unknown) => this.debug(message, toFieldNames(data)),
    });
  }

  async onModuleDestroy() {
    await this.logger.close();
  }

  log(message: string, logData: LogPayload = {}) {
    this.logger.info(message, { ...this.getLogMetadata(), logData });
  }

  error(error: unknown, logData: LogPayload = {}) {
    const payload: any = { ...this.getLogMetadata(), logData };
    const STACK_FRAMES_TO_REMOVE = 1;

    if (typeof error === 'string') {
      const stack = new Error().stack;
      const stackFrames = stack?.split('\n');

      stackFrames?.splice(1, STACK_FRAMES_TO_REMOVE);

      payload.stack = stackFrames ? stackFrames.join('\n') : stack;
    }

    this.logger.error(error, payload);
  }

  warn(message: string, logData: LogPayload = {}) {
    this.logger.warn(message, { ...this.getLogMetadata(), logData });
  }

  debug(message: string, logData: LogPayload = {}) {
    this.logger.debug(message, { ...this.getLogMetadata(), logData });
  }

  private getLogMetadata() {
    const metadata = {
      reqId: undefined,
    };

    const reqId = this.cls.get('requestId');

    if (reqId) {
      metadata.reqId = reqId;
    }

    const entity = this.cls.get('entity');

    if (entity && entity.type !== 'admin') {
      if (entity.type === 'customer') {
        // @ts-ignore
        metadata.entity = entity.customer;
      } else if (entity.type === 'endUser') {
        // @ts-ignore
        metadata.entity = entity.endUser;
      }
    }

    return metadata;
  }
}
