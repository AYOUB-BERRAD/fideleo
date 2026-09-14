import { z } from 'zod';

const connectionUrl = (protocols: readonly string[]) =>
  z
    .string()
    .url()
    .refine((value) => protocols.some((protocol) => value.startsWith(`${protocol}:`)), {
      message: `Expected protocol ${protocols.join(' or ')}`,
    });

const commonEnvironmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: connectionUrl(['postgresql', 'postgres']),
  REDIS_URL: connectionUrl(['redis', 'rediss']),
});

const apiEnvironmentSchema = commonEnvironmentSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
  HEALTHCHECK_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(1_500),
});

const migrationEnvironmentSchema = z.object({
  DATABASE_MIGRATION_URL: connectionUrl(['postgresql', 'postgres']),
});

const workOsEnvironmentSchema = z
  .object({
    WORKOS_API_KEY: z.string().min(1),
    WORKOS_CLIENT_ID: z.string().min(1),
    WORKOS_CUSTOMER_API_KEY: z.string().min(1),
    WORKOS_CUSTOMER_CLIENT_ID: z.string().min(1),
    WORKOS_AUTHKIT_ISSUER: connectionUrl(['https']),
  })
  .refine(
    ({ WORKOS_CLIENT_ID, WORKOS_CUSTOMER_CLIENT_ID }) =>
      WORKOS_CLIENT_ID !== WORKOS_CUSTOMER_CLIENT_ID,
    'Staff and Customer must use distinct WorkOS applications.',
  );

export type ApiEnvironment = z.infer<typeof apiEnvironmentSchema>;
export type RuntimeEnvironment = z.infer<typeof commonEnvironmentSchema>;
export type MigrationEnvironment = z.infer<typeof migrationEnvironmentSchema>;
export type WorkOsEnvironment = z.infer<typeof workOsEnvironmentSchema>;

export function parseApiEnvironment(
  environment: Record<string, string | undefined>,
): ApiEnvironment {
  return apiEnvironmentSchema.parse(environment);
}

export function parseRuntimeEnvironment(
  environment: Record<string, string | undefined>,
): RuntimeEnvironment {
  return commonEnvironmentSchema.parse(environment);
}

export function parseMigrationEnvironment(
  environment: Record<string, string | undefined>,
): MigrationEnvironment {
  return migrationEnvironmentSchema.parse(environment);
}

export function parseWorkOsEnvironment(
  environment: Record<string, string | undefined>,
): WorkOsEnvironment {
  return workOsEnvironmentSchema.parse(environment);
}
