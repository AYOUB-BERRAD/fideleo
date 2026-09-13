import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { checkRuntimeDependencies } from './dependency-probes';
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
@Module({
  controllers: [HealthController, TenantsController, StoresController],
  providers: [TenantDependencies, StoreDependencies],
})
export class AppModule {}
