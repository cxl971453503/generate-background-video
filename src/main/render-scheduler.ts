/** 全局渲染资源调度器。歌曲队列负责顺序，本模块负责跨队列的资源上限。 */
class RenderScheduler {
  private readonly limit: number;
  private active = 0;
  private waiting: Array<{
    jobId: string;
    run: () => Promise<void>;
    resolve: () => void;
    reject: (error: unknown) => void;
  }> = [];

  constructor(limit = 1) {
    this.limit = Math.max(1, limit);
  }

  run(jobId: string, operation: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiting.push({ jobId, run: operation, resolve, reject });
      void this.drain();
    });
  }

  get snapshot() {
    return {
      active: this.active,
      queued: this.waiting.length,
      limit: this.limit,
    };
  }

  private async drain() {
    while (this.active < this.limit && this.waiting.length > 0) {
      const request = this.waiting.shift()!;
      this.active += 1;
      void request
        .run()
        .then(request.resolve, request.reject)
        .finally(() => {
          this.active -= 1;
          void this.drain();
        });
    }
  }
}

export const renderScheduler = new RenderScheduler(
  Number(process.env.RENDER_MAX_ACTIVE_JOBS ?? 1),
);
