export type DependencyName = 'postgres' | 'redis';
export type DependencyProbe = () => Promise<void>;

export interface ReadinessReport {
  status: 'ready' | 'not_ready';
  checks: Record<DependencyName, 'up' | 'down'>;
}

export async function evaluateReadiness(
  probes: Record<DependencyName, DependencyProbe>,
): Promise<ReadinessReport> {
  const names = Object.keys(probes) as DependencyName[];
  const results = await Promise.allSettled(names.map((name) => probes[name]()));
  const checks = Object.fromEntries(
    names.map((name, index) => [name, results[index]?.status === 'fulfilled' ? 'up' : 'down']),
  ) as ReadinessReport['checks'];

  return {
    status: Object.values(checks).every((status) => status === 'up') ? 'ready' : 'not_ready',
    checks,
  };
}
