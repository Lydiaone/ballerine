import { env } from '@/env';
import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { ArgumentsHost, Catch, HttpException, InternalServerErrorException } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';
import { ValidationError } from '@/errors';
import { inspect } from 'node:util';
import { getReqMetadataObj } from '../utils/request-response/request';

/**
 * What is logged of an error. A client error's answer is what the client was told, and holds no
 * values. A server error's cause is logged by its kind, code and where it happened: its message
 * can quote what was being written, such as a database row.
 */
const describeError = (status: number, response: unknown) => {
  if (status < 500) return inspect(response);

  const cause =
    typeof response === 'object' && response !== null
      ? (response as { cause?: unknown }).cause
      : undefined;

  if (!(cause instanceof Error)) return 'Internal server error';

  const { code } = cause as { code?: unknown };

  return {
    cause: cause.name,
    ...(typeof code === 'string' && { code }),
    // Only the frames: a message of several lines continues into the stack text.
    stack: cause.stack
      ?.split('\n')
      .filter(line => line.trimStart().startsWith('at '))
      .slice(0, 7)
      .join('\n'),
  };
};

@Catch()
export class AllExceptionsFilter extends BaseExceptionFilter {
  constructor(private readonly logger: AppLoggerService, applicationRef?: HttpAdapterHost) {
    super(applicationRef?.httpAdapter);
  }

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    return this._handleHttpErrorResponse(exception, request, response);
  }

  private _handleHttpErrorResponse(exception: unknown, request: Request, response: Response) {
    const errors = exception instanceof ValidationError ? { errors: exception.getErrors() } : {};

    const serverError = this.getHttpException(exception);

    if (this._logErrorIfRelevant(serverError.getStatus())) {
      this.logError(request, serverError);
    }

    response
      .status(serverError.getStatus())
      .setHeader('Content-Type', 'application/json')
      .json({
        message:
          typeof serverError.getResponse() === 'string'
            ? serverError.getResponse()
            : serverError.message,
        statusCode: serverError.getStatus(),
        timestamp: new Date().toISOString(),
        path: request.url,
        ...errors,
      });
  }

  private getHttpException(exception: unknown) {
    if (this.isHttpException(exception)) {
      // Nest http error handler
      return exception;
    }

    return new InternalServerErrorException({
      cause: exception,
    });
  }

  isHttpException(error: unknown): error is HttpException {
    return error instanceof HttpException;
  }

  private _logErrorIfRelevant(status: number) {
    // Dont log 401/403 errors or log every error if debug
    return (status >= 400 && ![401, 403].includes(status)) || env.LOG_LEVEL === 'debug';
  }

  private logError(request: Request<unknown>, error: HttpException) {
    const status = error.getStatus();
    const message = this.composeLogMesesageForStatus(status);
    const errorRes = error.getResponse() as HttpException | undefined;

    this.logger.error(message, {
      name: error.name,
      status,
      error: describeError(status, errorRes),
      message: error.message,
      responseTime: Date.now() - request.startTime,
      ...getReqMetadataObj(request),
    });
  }

  private composeLogMesesageForStatus(status: number) {
    let message = `Outgoing response - Failure`;

    if (status >= 400 && status < 500) {
      message = message + ' - Client Error:';
    } else if (status >= 500) {
      message = message + ' - Server Error:';
    }

    return message;
  }
}
