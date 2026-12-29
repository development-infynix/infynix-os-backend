import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { FollowupStatus } from '../db/schema.js';
import type { CalendarEventView, LogEntry, TaskPatch } from './calendar.repository.js';
import type { Viewer } from './task-rules.js';

/*
 * Follow-up rules (docs/pipeline-module.md Part 6 §2) as pure functions over a row:
 * what status it's in now, which steps a viewer may take, what a step or an
 * edit writes. Roles: A the assignee, C the creator, O the Owner (who holds
 * every creator right, as with tasks).
 */

export const FOLLOWUP_ACTIONS = [
  'complete',
  'fail',
  'failed_reason',
  'cancel',
  'request_cancel',
  'approve_cancel',
  'decline_cancel',
  'withdraw_cancel',
  'reschedule',
  'reopen',
  'approve',
  // Q12: the assignee reports No answer (it goes for approval like complete);
  // the creator or Owner approves it (the deal shows No answer) or cancels it.
  'no_answer',
  'cancel_no_answer',
] as const;
export type FollowupAction = (typeof FOLLOWUP_ACTIONS)[number];
export type FollowupField = 'completionRemarks' | 'failedReason' | 'cancelReason' | 'dueAt' | 'reopenReason';

export interface FollowupAllowedAction {
  action: FollowupAction;
  to: FollowupStatus;
  fields: Partial<Record<FollowupField, 'required' | 'optional'>>;
}

export interface FollowupStepInput {
  completionRemarks?: string;
  failedReason?: string;
  cancelReason?: string;
  dueAt?: string;
  reopenReason?: string;
}

type Who = 'A' | 'C' | 'O';

interface Rule {
  action: FollowupAction;
  from: readonly FollowupStatus[];
  /** The status it lands in; null keeps the current one. */
  to: FollowupStatus | null;
  who: readonly Who[];
  /** The one input it needs; null for a plain decision. */
  field: FollowupField | null;
  /** An input it may also take. */
  optional?: FollowupField;
  /** Only on rows like this (e.g. a No answer waiting for approval). */
  when?: (row: CalendarEventView) => boolean;
}

/** Still open: being worked on, failed but fixable, or waiting on a cancel request. */
export const OPEN_FOLLOWUP_STATUSES: readonly FollowupStatus[] = ['follow_up', 'failed', 'request_cancelation'];

/** A deal has at most one of these at a time: open, or completed and waiting for approval. */
export const ACTIVE_FOLLOWUP_STATUSES: readonly FollowupStatus[] = [...OPEN_FOLLOWUP_STATUSES, 'completed'];

const RULES: readonly Rule[] = [
  // Only the assignee completes (they did the follow-up); the creator or Owner then approves it.
  { action: 'complete', from: ['follow_up', 'failed'], to: 'completed', who: ['A'], field: 'completionRemarks' },
  { action: 'fail', from: ['follow_up'], to: 'failed', who: ['A', 'C', 'O'], field: 'failedReason' },
  // F13: the assignee says why it failed, also when the clock failed it.
  { action: 'failed_reason', from: ['failed'], to: null, who: ['A'], field: 'failedReason' },
  // Only the creator or the Owner cancels; the assignee asks, with a reason, and they decide.
  { action: 'cancel', from: ['follow_up', 'failed'], to: 'cancelled', who: ['C', 'O'], field: 'cancelReason' },
  { action: 'request_cancel', from: ['follow_up', 'failed'], to: 'request_cancelation', who: ['A'], field: 'cancelReason' },
  { action: 'approve_cancel', from: ['request_cancelation'], to: 'cancelled', who: ['C', 'O'], field: null },
  // Declining or withdrawing goes back to where it was (and the clock may fail it then).
  { action: 'decline_cancel', from: ['request_cancelation'], to: null, who: ['C', 'O'], field: null },
  { action: 'withdraw_cancel', from: ['request_cancelation'], to: null, who: ['A'], field: null },
  // F13: only the creator or the Owner moves the date, so the assignee can't un-fail it.
  { action: 'reschedule', from: ['follow_up', 'failed'], to: 'follow_up', who: ['C', 'O'], field: 'dueAt' },
  { action: 'reopen', from: ['completed', 'cancelled'], to: 'follow_up', who: ['O'], field: 'dueAt', optional: 'reopenReason' },
  // The creator or Owner approves a completed follow-up: it ends and goes to the deal's History (final).
  // Not the assignee who completed it (see SELF_APPROVAL), unless they're the Owner.
  { action: 'approve', from: ['completed'], to: 'approved', who: ['C', 'O'], field: null },
  // Q12: no one picked up. Remarks are optional; it waits for approval like a completed one.
  { action: 'no_answer', from: ['follow_up', 'failed'], to: 'completed', who: ['A'], field: null, optional: 'completionRemarks' },
  // The creator or Owner may cancel a No answer instead of approving it, with an optional reason.
  {
    action: 'cancel_no_answer',
    from: ['completed'],
    to: 'cancelled',
    who: ['C', 'O'],
    field: null,
    optional: 'cancelReason',
    when: (row) => row.outcome === 'no_answer',
  },
];

/** F4: a follow-up whose time has passed is failed, whether or not that's been saved yet. */
export function followupStatusAt(row: Pick<CalendarEventView, 'status' | 'endsAt'>, now = Date.now()): FollowupStatus {
  const status = row.status as FollowupStatus;
  return status === 'follow_up' && now >= Date.parse(row.endsAt) ? 'failed' : status;
}

/** Where a declined or withdrawn cancel request goes back to (failed if its time has passed). */
function backTo(row: CalendarEventView, status: FollowupStatus): FollowupStatus {
  if (status !== 'request_cancelation') return status;
  return row.previousStatus === 'failed' ? 'failed' : 'follow_up';
}

function rolesOn(row: CalendarEventView, viewer: Viewer): Set<Who> {
  const roles = new Set<Who>();
  if (row.assigneeId === viewer.id) roles.add('A');
  if (row.createdBy === viewer.id) roles.add('C');
  if (viewer.role === 'owner') roles.add('O');
  return roles;
}

/**
 * The assignee doesn't approve their own work: a follow-up someone made for
 * themselves is approved by the Owner. The Owner, with no one above, may.
 */
const selfApproval = (row: CalendarEventView, viewer: Viewer) => row.assigneeId === viewer.id && viewer.role !== 'owner';

/** Steps the assignee may only take once the follow-up's day has come. */
const ON_THE_DAY: readonly FollowupAction[] = ['complete', 'fail', 'no_answer'];

/** Whether the follow-up's day (company timezone) has started. */
export const dayHasCome = (row: Pick<CalendarEventView, 'dueDayStart' | 'endsAt'>, now = Date.now()) =>
  now >= Date.parse(row.dueDayStart ?? row.endsAt);

export function allowedFollowupActions(row: CalendarEventView, viewer: Viewer, now = Date.now()): FollowupAllowedAction[] {
  const status = followupStatusAt(row, now);
  const roles = rolesOn(row, viewer);
  const manages = roles.has('C') || roles.has('O');
  // The assignee completes or fails it on its day (or later), not before; the creator and Owner any time.
  const early = !manages && !dayHasCome(row, now);
  return RULES.filter(
    (rule) =>
      rule.from.includes(status) &&
      (!rule.when || rule.when(row)) &&
      rule.who.some((who) => roles.has(who)) &&
      // An assignee who also created it (or the Owner) just cancels; no one to ask.
      !(manages && (rule.action === 'request_cancel' || rule.action === 'withdraw_cancel')) &&
      !(early && ON_THE_DAY.includes(rule.action)) &&
      !(rule.action === 'approve' && selfApproval(row, viewer)),
  ).map((rule) => ({
    action: rule.action,
    to: rule.to ?? backTo(row, status),
    fields: {
      ...(rule.field ? { [rule.field]: 'required' as const } : {}),
      ...(rule.optional ? { [rule.optional]: 'optional' as const } : {}),
    },
  }));
}

/** Creator or Owner. */
export const managesFollowup = (row: CalendarEventView, viewer: Viewer) =>
  viewer.role === 'owner' || row.createdBy === viewer.id;

/** §2: the creator or the Owner edits while it's open (follow_up or failed). */
export function canEditFollowup(row: CalendarEventView, viewer: Viewer, now = Date.now()) {
  const status = followupStatusAt(row, now);
  return managesFollowup(row, viewer) && (status === 'follow_up' || status === 'failed');
}

/** §2: the creator while follow_up or cancelled; the Owner at any time. */
export function canDeleteFollowup(row: CalendarEventView, viewer: Viewer, now = Date.now()) {
  if (viewer.role === 'owner') return true;
  const status = followupStatusAt(row, now);
  return row.createdBy === viewer.id && (status === 'follow_up' || status === 'cancelled');
}

const trimmed = (value: string | undefined) => {
  const t = value?.trim();
  return t ? t : null;
};

/** A follow-up time must be a valid instant in the future. */
export function futureInstant(value: string, now = Date.now()): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new BadRequestException('dueAt must be a valid date and time.');
  if (date.getTime() <= now) throw new BadRequestException('The follow-up time must be in the future.');
  return date;
}

const FIELD_INPUTS: readonly FollowupField[] = ['completionRemarks', 'failedReason', 'cancelReason', 'dueAt', 'reopenReason'];

/** One step: checks it's allowed and has its input, and says what to write and log. */
export function applyFollowupStep(
  row: CalendarEventView,
  viewer: Viewer,
  action: string,
  input: FollowupStepInput,
  now = Date.now(),
): { patch: TaskPatch; log: LogEntry } {
  const rule = RULES.find((r) => r.action === action);
  if (!rule) throw new BadRequestException(`${action} isn't a follow-up step.`);
  const status = followupStatusAt(row, now);
  const allowed = allowedFollowupActions(row, viewer, now).some((a) => a.action === action);
  if (!allowed) {
    const viewerRoles = rolesOn(row, viewer);
    throw new ForbiddenException(
      rule.from.includes(status) && ON_THE_DAY.includes(rule.action) && viewerRoles.has('A') && !dayHasCome(row, now)
        ? 'You can update this follow-up from its day onwards.'
        : rule.from.includes(status)
        ? "You can't take this step on this follow-up."
        : `This step isn't available while the follow-up is ${status.replace('_', ' ')}.`,
    );
  }
  for (const name of FIELD_INPUTS) {
    if (name !== rule.field && name !== rule.optional && input[name] !== undefined) {
      throw new BadRequestException(`This step doesn't take ${name}.`);
    }
  }
  const value = rule.field ? trimmed(input[rule.field]) : null;
  if (rule.field && !value) throw new BadRequestException(`This step needs ${rule.field}.`);

  const to = rule.to ?? backTo(row, status);
  const patch: TaskPatch = {};
  // Save the clock's failure too, so the stored status matches what was acted on.
  if (to !== row.status) patch.status = to;
  switch (rule.action) {
    case 'complete':
      patch.completion_remarks = value;
      if (row.outcome) patch.outcome = null;
      break;
    case 'no_answer':
      patch.completion_remarks = trimmed(input.completionRemarks);
      patch.outcome = 'no_answer';
      break;
    case 'cancel_no_answer':
      patch.cancel_reason = trimmed(input.cancelReason);
      break;
    case 'fail':
    case 'failed_reason':
      patch.failed_reason = value;
      break;
    case 'cancel':
      patch.cancel_reason = value;
      break;
    case 'request_cancel':
      patch.cancel_reason = value;
      // Remembered so a decline or withdrawal goes back to it.
      patch.previous_status = status;
      break;
    case 'approve_cancel':
      patch.previous_status = null;
      break;
    case 'decline_cancel':
    case 'withdraw_cancel':
      patch.cancel_reason = null;
      patch.previous_status = null;
      break;
    case 'reschedule':
    case 'reopen':
      if (rule.action === 'reopen') patch.reopen_reason = trimmed(input.reopenReason);
      patch.ends_at = futureInstant(value ?? '', now);
      patch.failed_reason = null;
      patch.completion_remarks = null;
      patch.cancel_reason = null;
      if (row.outcome) patch.outcome = null;
      break;
  }
  return {
    patch,
    log: {
      action: rule.action,
      fromStatus: status,
      toStatus: to,
      reason: stepReason(rule, input, value, row),
      meta: rule.field === 'dueAt' ? { dueAt: (patch.ends_at as Date).toISOString() } : {},
    },
  };
}

/** What a step's log line quotes: its reason or remarks, if any. */
function stepReason(rule: Rule, input: FollowupStepInput, value: string | null, row: CalendarEventView): string | null {
  if (rule.action === 'reopen') return trimmed(input.reopenReason);
  if (rule.action === 'no_answer') return trimmed(input.completionRemarks);
  if (rule.action === 'cancel_no_answer') return trimmed(input.cancelReason);
  if (rule.field === 'dueAt') return null;
  return value ?? row.cancelReason ?? null;
}

/**
 * An edit by the creator or the Owner: title, notes, the time (which is a
 * reschedule), and another person and/or client, checked by the caller like
 * creating (`move`). The assignee always owns the deal (F11).
 */
export function buildFollowupEdit(
  row: CalendarEventView,
  input: { title?: string; description?: string; dueAt?: string },
  now = Date.now(),
  move: { dealId: string; assigneeId: string } | null = null,
): { patch: TaskPatch; log: LogEntry } {
  const patch: TaskPatch = {};
  const changed: string[] = [];
  if (move) {
    if (move.dealId !== row.dealId) {
      patch.deal_id = move.dealId;
      changed.push('client');
    }
    if (move.assigneeId !== row.assigneeId) {
      patch.assignee_id = move.assigneeId;
      changed.push('assignee');
    }
  }
  if (input.title !== undefined) {
    const title = input.title.trim();
    if (!title) throw new BadRequestException('Give it a title.');
    if (title !== row.title) {
      patch.title = title;
      changed.push('title');
    }
  }
  if (input.description !== undefined) {
    const notes = trimmed(input.description);
    if (notes && notes.length > 2000) throw new BadRequestException('Notes can be at most 2000 characters.');
    if (notes !== row.description) {
      patch.description = notes;
      changed.push('notes');
    }
  }
  if (input.dueAt !== undefined) {
    const due = futureInstant(input.dueAt, now);
    if (due.getTime() !== Date.parse(row.endsAt)) {
      patch.ends_at = due;
      changed.push('time');
      // Moving a failed follow-up to a new time opens it again (a reschedule).
      if (followupStatusAt(row, now) === 'failed') {
        patch.status = 'follow_up';
        patch.failed_reason = null;
      }
    }
  }
  if (!changed.length) throw new BadRequestException('Nothing to change.');
  return { patch, log: { action: 'updated', meta: { changed } } };
}
