import createClient, { type Client, type ClientOptions } from 'openapi-fetch';
import type { paths } from './generated/v1';

export type { components, operations, paths } from './generated/v1';

export type FideleoApiClient = Client<paths>;

export function createFideleoApiClient(options: ClientOptions = {}): FideleoApiClient {
  return createClient<paths>({ baseUrl: '/v1', ...options });
}
