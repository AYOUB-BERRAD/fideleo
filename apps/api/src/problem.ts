import { Catch, type ArgumentsHost, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

export interface ProblemDetail {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  instance: string;
  requestId: string;
  errors?: Array<{ path: string; code: string }>;
}

export class ProblemException extends HttpException {
  constructor(readonly problem: ProblemDetail) {
    super(problem, problem.status);
  }
}

@Catch(ProblemException)
export class ProblemExceptionFilter implements ExceptionFilter<ProblemException> {
  catch(exception: ProblemException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<FastifyReply>();
    const request = host.switchToHttp().getRequest<FastifyRequest>();
    response
      .status(exception.problem.status)
      .type('application/problem+json')
      .send({ ...exception.problem, instance: request.url });
  }
}
