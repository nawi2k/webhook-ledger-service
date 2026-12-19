export interface QueueJob<T> {
  id: string;
  payload: T;
  attempts: number;
  maxRetries: number;
  status: 'PENDING' | 'RETRYING' | 'COMPLETED' | 'DEAD_LETTER';
  lastError?: string;
}

export interface RetryQueueOptions {
  maxRetries: number;
  baseDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class RetryQueue<T> {
  private readonly jobs = new Map<string, QueueJob<T>>();
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: RetryQueueOptions) {
    this.maxRetries = options.maxRetries;
    this.baseDelayMs = options.baseDelayMs;
    this.sleep = options.sleep ?? defaultSleep;
  }

  getJob(id: string): QueueJob<T> | undefined {
    return this.jobs.get(id);
  }

  listJobs(): QueueJob<T>[] {
    return Array.from(this.jobs.values());
  }

  async enqueueAndProcess(
    id: string,
    payload: T,
    handler: (payload: T) => Promise<void>
  ): Promise<QueueJob<T>> {
    const job: QueueJob<T> = {
      id,
      payload,
      attempts: 0,
      maxRetries: this.maxRetries,
      status: 'PENDING',
    };
    this.jobs.set(id, job);

    while (true) {
      job.attempts += 1;
      try {
        await handler(payload);
        job.status = 'COMPLETED';
        job.lastError = undefined;
        return job;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        job.lastError = message;

        if (job.attempts > this.maxRetries) {
          job.status = 'DEAD_LETTER';
          return job;
        }

        job.status = 'RETRYING';
        const delay = this.baseDelayMs * 2 ** (job.attempts - 1);
        await this.sleep(delay);
      }
    }
  }
}