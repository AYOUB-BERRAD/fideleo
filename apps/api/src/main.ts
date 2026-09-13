import 'reflect-metadata';
import { parseApiEnvironment } from '@fideleo/config';
import { createApiApplication } from './app';

async function bootstrap() {
  const environment = parseApiEnvironment(process.env);
  const app = await createApiApplication();
  await app.listen(environment.PORT, '127.0.0.1');
}

bootstrap().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
