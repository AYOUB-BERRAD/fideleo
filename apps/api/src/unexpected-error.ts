import { Catch, HttpException, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';

const safeToken = (value: unknown): string | null =>
  typeof value === 'string' && /^[A-Za-z0-9_]{1,80}$/u.test(value) ? value : null;

const hasClientStatus = (error: object): boolean =>
  'statusCode' in error &&
  typeof error.statusCode === 'number' &&
  error.statusCode >= 400 &&
  error.statusCode < 500;

/**
 * Décrit une erreur inattendue sans donnée personnelle : nom et code de l'erreur, modèle de route et
 * identifiant de requête. Le message, la pile et l'URL réelle peuvent contenir des données client :
 * ils ne sont jamais écrits (docs/06-security-and-operations.md).
 */
export function unexpectedErrorLog(
  exception: unknown,
  request: { method: string; route: string | undefined; requestId: unknown },
): Record<string, string | null> | null {
  if (exception instanceof HttpException && exception.getStatus() < 500) return null;
  const error = typeof exception === 'object' && exception !== null ? exception : {};
  if (hasClientStatus(error)) return null;
  return {
    code: 'API_UNEXPECTED_ERROR',
    service: 'api',
    error_name: 'name' in error ? safeToken(error.name) : null,
    error_code: 'code' in error ? safeToken(error.code) : null,
    constraint: 'constraint' in error ? safeToken(error.constraint) : null,
    method: safeToken(request.method),
    route: request.route ?? null,
    request_id: typeof request.requestId === 'string' ? request.requestId : null,
  };
}

/** Journalise les erreurs 5xx, auparavant invisibles, puis garde la réponse standard de Nest. */
@Catch()
export class UnexpectedErrorFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<FastifyRequest>();
    const log = unexpectedErrorLog(exception, {
      method: request.method,
      route: request.routeOptions.url,
      requestId: request.headers['x-request-id'],
    });
    if (log) console.error(JSON.stringify(log));
    super.catch(exception, host);
  }
}
