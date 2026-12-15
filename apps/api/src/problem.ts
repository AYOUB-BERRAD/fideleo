import { Catch, type ArgumentsHost, type ExceptionFilter, HttpException } from '@nestjs/common';
import { problemDetailSchema, type ApiErrorCode, type ProblemDetail } from '@fideleo/contracts';
import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export class ProblemException extends HttpException {
  constructor(readonly problem: ProblemDetail) {
    super(problem, problem.status);
  }
}

export function requestId(header: string | undefined): string {
  return header && isUuid(header) ? header : randomUUID();
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
}

export function problem(
  status: number,
  code: ApiErrorCode,
  title: string,
  detail: string,
  currentRequestId: string,
  errors?: ProblemDetail['errors'],
): ProblemException {
  return new ProblemException(
    problemDetailSchema.parse({
      type: `https://fideleo.dev/problems/${code.toLowerCase().replaceAll('_', '-')}`,
      title,
      status,
      code,
      detail,
      instance: '',
      requestId: currentRequestId,
      ...(errors ? { errors } : {}),
    }),
  );
}

// Keep the public `errors[].code` values published before the Zod 4 upgrade.
function legacyIssueCode(code: string, issue: object): string {
  if (code === 'invalid_format') return 'invalid_string';
  if (code === 'invalid_value')
    return 'values' in issue && Array.isArray(issue.values) && issue.values.length === 1
      ? 'invalid_literal'
      : 'invalid_enum_value';
  if (code === 'invalid_union' && 'discriminator' in issue) return 'invalid_union_discriminator';
  return code;
}

export function asValidationErrors(error: unknown): ProblemDetail['errors'] {
  if (
    typeof error !== 'object' ||
    error === null ||
    !('issues' in error) ||
    !Array.isArray(error.issues)
  ) {
    return [{ path: '$', code: 'INVALID_VALUE' }];
  }
  return error.issues.map((issue: unknown) => {
    if (typeof issue !== 'object' || issue === null) return { path: '$', code: 'INVALID_VALUE' };
    const path = 'path' in issue && Array.isArray(issue.path) ? issue.path.join('.') : '$';
    const code =
      'code' in issue && typeof issue.code === 'string'
        ? legacyIssueCode(issue.code, issue).toUpperCase()
        : 'INVALID_VALUE';
    return { path: path || '$', code };
  });
}

@Catch(ProblemException)
export class ProblemExceptionFilter implements ExceptionFilter<ProblemException> {
  catch(exception: ProblemException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<FastifyReply>();
    const request = host.switchToHttp().getRequest<FastifyRequest>();
    response
      .status(exception.problem.status)
      .type('application/problem+json')
      .send({ ...exception.problem, instance: request.routeOptions.url ?? '/v1' });
  }
}
