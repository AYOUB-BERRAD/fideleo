import {
  Controller,
  type DynamicModule,
  Get,
  Module,
  ServiceUnavailableException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { checkRuntimeDependencies } from './dependency-probes';
import {
  AuthenticationGuard,
  createWorkOsSessionAuthenticator,
  SESSION_AUTHENTICATOR,
  type SessionAuthenticator,
} from './authentication';
import { SessionController } from './session.controller';
import { StaffAuthorization } from './staff-authorization';
import { TenantDependencies, TenantsController } from './tenants.controller';
import { StoreDependencies, StoresController } from './stores.controller';

@Controller('health')
class HealthController {
  @Get('live')
  live() {
    return { status: 'ok', service: 'fideleo-api', stage: 'scaffold' };
  }

  @Get('ready')
  async ready() {
    const report = await checkRuntimeDependencies();
    if (report.status !== 'ready') {
      throw new ServiceUnavailableException(report);
    }
    return report;
  }
}

// Add domain modules in Jira order. Health endpoints remain infrastructure-only.
@Module({})
export class AppModule {
  static register(sessionAuthenticator?: SessionAuthenticator): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, SessionController, TenantsController, StoresController],
      providers: [
        TenantDependencies,
        StoreDependencies,
        StaffAuthorization,
        {
          provide: SESSION_AUTHENTICATOR,
          useValue: sessionAuthenticator ?? createWorkOsSessionAuthenticator(),
        },
        AuthenticationGuard,
        { provide: APP_GUARD, useExisting: AuthenticationGuard },
      ],
    };
  }
}
