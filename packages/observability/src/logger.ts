import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogRecord {
  ts: string;
  level: LogLevel;
  msg: string;
  trace_id?: string;
  [key: string]: unknown;
}

export interface LoggerOptions {
  /** Optional JSONL file destination in addition to stdout. */
  filePath?: string;
  /** Minimum level written. */
  level?: LogLevel;
  /** Static fields stamped onto every record (e.g. component name). */
  base?: Record<string, unknown>;
  /** Suppress stdout (used by tests). */
  silent?: boolean;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export class Logger {
  private readonly opts: Required<Pick<LoggerOptions, 'level' | 'silent'>> &
    Pick<LoggerOptions, 'filePath' | 'base'>;

  constructor(opts: LoggerOptions = {}) {
    this.opts = { level: opts.level ?? 'info', silent: opts.silent ?? false, filePath: opts.filePath, base: opts.base };
    if (opts.filePath) mkdirSync(dirname(opts.filePath), { recursive: true });
  }

  child(base: Record<string, unknown>): Logger {
    return new Logger({ ...this.opts, base: { ...this.opts.base, ...base } });
  }

  log(level: LogLevel, msg: string, fields: Record<string, unknown> = {}): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.opts.level]) return;
    const record: LogRecord = { ts: new Date().toISOString(), level, msg, ...this.opts.base, ...fields };
    const line = JSON.stringify(record);
    if (!this.opts.silent) {
      // eslint-disable-next-line no-console
      (level === 'error' ? console.error : console.log)(line);
    }
    if (this.opts.filePath) {
      try {
        appendFileSync(this.opts.filePath, line + '\n');
      } catch {
        /* logging must never crash the agent */
      }
    }
  }

  debug(msg: string, fields?: Record<string, unknown>): void { this.log('debug', msg, fields); }
  info(msg: string, fields?: Record<string, unknown>): void { this.log('info', msg, fields); }
  warn(msg: string, fields?: Record<string, unknown>): void { this.log('warn', msg, fields); }
  error(msg: string, fields?: Record<string, unknown>): void { this.log('error', msg, fields); }
}
