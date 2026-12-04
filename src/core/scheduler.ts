import type {
  ScheduledJobHandler,
  SchedulerLike,
  SchedulerTickResult,
} from '../discord/types.js';
import type { Logger } from '../utils/logger.js';

interface RegisteredJob {
  name: string;
  handler: ScheduledJobHandler;
}

export class Scheduler implements SchedulerLike {
  private readonly jobs: RegisteredJob[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private tickInFlight = false;

  constructor(private readonly logger: Logger) {}

  registerJob(name: string, handler: ScheduledJobHandler): void {
    const existing = this.jobs.find((j) => j.name === name);
    if (existing) {
      existing.handler = handler;
      return;
    }
    this.jobs.push({ name, handler });
  }

  getRegisteredJobs(): string[] {
    return this.jobs.map((j) => j.name);
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  async runOnce(now: Date = new Date()): Promise<SchedulerTickResult> {
    if (this.tickInFlight) {
      return {
        ran: 0,
        polls_closed: 0,
        events_reminded: 0,
        reminders_sent: 0,
        announcements_sent: 0,
        errors: [],
      };
    }

    this.tickInFlight = true;
    const errors: Array<{ job: string; error: unknown }> = [];
    let ran = 0;
    let pollsClosed = 0;
    let eventsReminded = 0;
    let remindersSent = 0;
    let announcementsSent = 0;

    try {
      for (const job of this.jobs) {
        try {
          const result = await job.handler(now);
          ran += 1;
          if (result && typeof result === 'object') {
            if (typeof result.polls_closed === 'number' && Number.isFinite(result.polls_closed)) {
              pollsClosed += result.polls_closed;
            }
            if (typeof result.events_reminded === 'number' && Number.isFinite(result.events_reminded)) {
              eventsReminded += result.events_reminded;
            }
            if (typeof result.reminders_sent === 'number' && Number.isFinite(result.reminders_sent)) {
              remindersSent += result.reminders_sent;
            }
            if (typeof result.announcements_sent === 'number' && Number.isFinite(result.announcements_sent)) {
              announcementsSent += result.announcements_sent;
            }
          }
        } catch (err) {
          errors.push({ job: job.name, error: err });
          this.logger.error('Scheduled job failed', {
            job: job.name,
            err,
          });
        }
      }
      return {
        ran,
        polls_closed: pollsClosed,
        events_reminded: eventsReminded,
        reminders_sent: remindersSent,
        announcements_sent: announcementsSent,
        errors,
      };
    } finally {
      this.tickInFlight = false;
    }
  }

  start(intervalMs = 15_000): void {
    if (this.timer !== null) {
      return;
    }
    const safeInterval = Math.max(50, Math.floor(intervalMs));
    this.timer = setInterval(() => {
      void this.runOnce(new Date());
    }, safeInterval);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
