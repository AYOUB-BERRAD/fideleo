import { Controller, Headers, HttpCode, Inject, Post } from '@nestjs/common';
import {
  CurrentIdentity,
  SESSION_AUTHENTICATOR,
  type AuthenticatedIdentity,
  type SessionAuthenticator,
} from './authentication';
import { requestId } from './problem';
import { mapAccessError } from './staff-authorization';

@Controller('auth/session')
export class SessionController {
  constructor(@Inject(SESSION_AUTHENTICATOR) private readonly sessions: SessionAuthenticator) {}

  @Post('revocation')
  @HttpCode(204)
  async revoke(
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('x-request-id') requestIdHeader?: string,
  ): Promise<void> {
    try {
      await this.sessions.revoke(identity);
    } catch (error) {
      return mapAccessError(error, requestId(requestIdHeader));
    }
  }
}
