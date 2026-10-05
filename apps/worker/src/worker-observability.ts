import {
  WORKER_COMPONENTS,
  type WorkerComponent,
  type WorkerComponentMetrics,
} from '@fideleo/database';

export type WorkerOperations = Record<WorkerComponent, () => Promise<number>>;

export interface ObservedWorkerIteration {
  status: 'RUNNING' | 'FAILED';
  failedComponent: WorkerComponent | null;
  failureCode: string | null;
  componentMetrics: WorkerComponentMetrics;
}

const safeInteger = (value: number, maximum: number): number =>
  Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : 0;

export async function observeWorkerIteration(
  operations: WorkerOperations,
  monotonicNow: () => number = () => performance.now(),
): Promise<ObservedWorkerIteration> {
  const outcomes = await Promise.all(
    WORKER_COMPONENTS.map(async (component) => {
      const started = monotonicNow();
      try {
        const processed = await operations[component]();
        return {
          component,
          failed: false,
          metric: {
            durationMs: safeInteger(Math.ceil(monotonicNow() - started), 86_400_000),
            processed: safeInteger(processed, 1_000_000),
          },
        };
      } catch {
        return {
          component,
          failed: true,
          metric: {
            durationMs: safeInteger(Math.ceil(monotonicNow() - started), 86_400_000),
            processed: 0,
          },
        };
      }
    }),
  );
  const componentMetrics = Object.fromEntries(
    outcomes.map(({ component, metric }) => [component, metric]),
  ) as WorkerComponentMetrics;
  const failure = outcomes.find(({ failed }) => failed);
  return failure
    ? {
        status: 'FAILED',
        failedComponent: failure.component,
        failureCode: `${failure.component.toUpperCase()}_FAILED`,
        componentMetrics,
      }
    : { status: 'RUNNING', failedComponent: null, failureCode: null, componentMetrics };
}

export function workerObservationLog(input: {
  operationId: string;
  sequence: number;
  observation: ObservedWorkerIteration;
}): Record<string, string | number | null> {
  return {
    code:
      input.observation.status === 'RUNNING'
        ? 'WORKER_ITERATION_COMPLETED'
        : 'WORKER_ITERATION_FAILED',
    status: input.observation.status.toLowerCase(),
    operation_id: input.operationId,
    sequence: input.sequence,
    failed_component: input.observation.failedComponent,
    failure_code: input.observation.failureCode,
    processed: Object.values(input.observation.componentMetrics).reduce(
      (total, metric) => total + metric.processed,
      0,
    ),
  };
}
