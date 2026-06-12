import { randomUUID } from 'node:crypto';

export function newTraceId(): string {
  return `trace_${randomUUID()}`;
}

export function newAttemptId(): string {
  return `attempt_${randomUUID()}`;
}
