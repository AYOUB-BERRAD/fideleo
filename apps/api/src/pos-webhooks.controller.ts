import { PosWebhookError, ReceivePosWebhook } from '@fideleo/application';
import { parseApiEnvironment } from '@fideleo/config';
import {
  parsePosEventV1,
  posWebhookAcceptedResponseSchema,
  type PosWebhookAcceptedResponse,
} from '@fideleo/contracts';
import { PostgresPosWebhookRepository } from '@fideleo/database';
import {
  Controller,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Req,
  Res,
  type OnModuleDestroy,
  type RawBodyRequest,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { apiPool } from './database-pool';
import { PublicRoute } from './authentication';
import { EnvironmentPosWebhookSecretResolver } from './pos-webhook-secret-resolver';
import { isUuid, problem, requestId } from './problem';

export interface PosWebhookOperations {
  execute(
    command: Parameters<ReceivePosWebhook['execute']>[0],
  ): ReturnType<ReceivePosWebhook['execute']>;
}

@Injectable()
export class PosWebhookDependencies implements OnModuleDestroy, PosWebhookOperations {
  private readonly pool: Pool;
  private readonly receiver: ReceivePosWebhook;

  constructor() {
    const environment = parseApiEnvironment(process.env);
    this.pool = apiPool(environment);
    const repository = new PostgresPosWebhookRepository(this.pool);
    this.receiver = new ReceivePosWebhook(
      repository,
      new EnvironmentPosWebhookSecretResolver(process.env),
      repository,
      repository,
      {
        bodyLimitBytes: environment.POS_WEBHOOK_BODY_LIMIT_BYTES,
        timestampToleranceSeconds: environment.POS_WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS,
        rateLimitPerMinute: environment.POS_WEBHOOK_RATE_LIMIT_PER_MINUTE,
        parseEvent: parsePosEventV1,
      },
    );
  }

  execute(command: Parameters<ReceivePosWebhook['execute']>[0]) {
    return this.receiver.execute(command);
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}

function mapPosWebhookError(
  error: PosWebhookError,
  currentRequestId: string,
  reply: FastifyReply,
): never {
  const status =
    error.code === 'POS_WEBHOOK_UNAUTHORIZED'
      ? 401
      : error.code === 'POS_WEBHOOK_PAYLOAD_TOO_LARGE'
        ? 413
        : error.code === 'POS_WEBHOOK_RATE_LIMITED'
          ? 429
          : error.code === 'POS_EVENT_INVALID'
            ? 422
            : 503;
  if (status === 429 && error.retryAfterSeconds !== undefined) {
    reply.header('Retry-After', String(error.retryAfterSeconds));
  }
  throw problem(
    status,
    error.code,
    status === 401
      ? 'POS webhook unauthorized'
      : status === 413
        ? 'POS webhook payload too large'
        : status === 429
          ? 'POS webhook rate limited'
          : status === 422
            ? 'POS event invalid'
            : 'POS webhook configuration unavailable',
    error.message,
    currentRequestId,
  );
}

@Controller('integrations/pos')
@PublicRoute()
export class PosWebhooksController {
  constructor(@Inject(PosWebhookDependencies) private readonly webhooks: PosWebhookOperations) {}

  @Post(':connectionId/events')
  @HttpCode(202)
  async receive(
    @Param('connectionId') connectionId: string,
    @Headers('x-fideleo-pos-timestamp') timestampHeader: string | undefined,
    @Headers('x-fideleo-pos-signature') signatureHeader: string | undefined,
    @Headers('x-request-id') requestIdHeader: string | undefined,
    @Req() request: RawBodyRequest<FastifyRequest>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<PosWebhookAcceptedResponse> {
    const currentRequestId = requestId(requestIdHeader);
    const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
    if (contentType !== 'application/json') {
      throw problem(
        422,
        'POS_EVENT_INVALID',
        'POS event invalid',
        'The POS webhook content type must be application/json.',
        currentRequestId,
      );
    }
    if (!isUuid(connectionId)) {
      throw problem(
        401,
        'POS_WEBHOOK_UNAUTHORIZED',
        'POS webhook unauthorized',
        'The POS webhook could not be authenticated.',
        currentRequestId,
      );
    }
    if (!request.rawBody) {
      throw problem(
        503,
        'POS_WEBHOOK_CONFIGURATION_UNAVAILABLE',
        'POS webhook configuration unavailable',
        'The POS webhook raw body is unavailable.',
        currentRequestId,
      );
    }
    try {
      return posWebhookAcceptedResponseSchema.parse(
        await this.webhooks.execute({
          connectionId,
          timestampHeader,
          signatureHeader,
          rawBody: request.rawBody,
        }),
      );
    } catch (error) {
      if (error instanceof PosWebhookError) {
        return mapPosWebhookError(error, currentRequestId, reply);
      }
      throw error;
    }
  }
}
