import { describe, expect, it } from 'vitest';
import type { CalendarEventView } from './calendar.repository.js';
import {
  allowedFollowupActions,
  applyFollowupStep,
  buildFollowupEdit,
  canDeleteFollowup,
  canEditFollowup,
  followupStatusAt,
} from './followup-rules.js';
import type { Viewer } from './task-rules.js';

const NOW = Date.parse('2026-12-23T10:00:00Z');
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const owner: Viewer = { id: 'o', role: 'owner' };
const creator: Viewer = { id: 'c', role: 'manager' };
const assignee: Viewer = { id: 'a', role: 'staff' };
const stranger: Viewer = { id: 's', role: 'staff' };

function followup(over: Partial<CalendarEventView> = {}): CalendarEventView {
  return {
    id: 'f1',
    type: 'followup',
    title: 'Call about quote',
    description: null,
    status: 'follow_up',
    startsAt: iso(NOW - HOUR),
    endsAt: iso(NOW + HOUR),
    // Its day has started (the assignee may act).
    dueDayStart: iso(NOW - 9 * HOUR),
    createdBy: 'c',
    assigneeId: 'a',
    failedReason: null,
    completionRemarks: null,
    cancelReason: null,
    ...over,
  } as CalendarEventView;
}

const actions = (row: CalendarEventView, viewer: Viewer) =>
  allowedFollowupActions(row, viewer, NOW).map((a) => a.action).sort();

describe('follow-up rules', () => {
  it('fails by the clock once its time passes (F4)', () => {
    expect(followupStatusAt(followup(), NOW)).toBe('follow_up');
    expect(followupStatusAt(followup({ endsAt: iso(NOW - 1) }), NOW)).toBe('failed');
    expect(followupStatusAt(followup({ status: 'completed', endsAt: iso(NOW - 1) }), NOW)).toBe('completed');
  });

  it('offers each role its steps (§2)', () => {
    // The assignee asks to cancel; only the creator or the Owner cancels.
    expect(actions(followup(), assignee)).toEqual(['complete', 'fail', 'no_answer', 'request_cancel']);
    // Only the assignee completes: the creator approves their work afterwards.
    expect(actions(followup(), creator)).toEqual(['cancel', 'fail', 'reschedule']);
    expect(actions(followup(), stranger)).toEqual([]);
    const failed = followup({ endsAt: iso(NOW - HOUR) });
    // F13: the assignee can say why, but not move the date.
    expect(actions(failed, assignee)).toEqual(['complete', 'failed_reason', 'no_answer', 'request_cancel']);
    expect(actions(failed, creator)).toEqual(['cancel', 'reschedule']);
    expect(actions(followup({ status: 'completed' }), owner)).toEqual(['approve', 'reopen']);
    expect(actions(followup({ status: 'completed' }), creator)).toEqual(['approve']);
  });

  it('lets the creator or Owner approve a completed follow-up, and nothing follows', () => {
    const done = followup({ status: 'completed', completionRemarks: 'Talked' });
    expect(actions(done, creator)).toContain('approve');
    expect(actions(done, owner)).toContain('approve');
    expect(actions(done, assignee)).not.toContain('approve');
    expect(applyFollowupStep(done, creator, 'approve', {}, NOW).patch.status).toBe('approved');
    expect(actions(followup({ status: 'approved' }), owner)).toEqual([]);
  });

  it("doesn't let anyone approve their own work, except the Owner", () => {
    // A manager's follow-up for themselves: they complete it, the Owner approves.
    const own = followup({ createdBy: 'c', assigneeId: 'c' });
    expect(actions(own, creator)).toContain('complete');
    const done = followup({ createdBy: 'c', assigneeId: 'c', status: 'completed' });
    expect(actions(done, creator)).not.toContain('approve');
    expect(actions(done, owner)).toContain('approve');
    // The Owner's own follow-up: the Owner approves it.
    expect(actions(followup({ createdBy: 'o', assigneeId: 'o', status: 'completed' }), owner)).toContain('approve');
  });

  it('lets the assignee complete or fail it only from its day', () => {
    const tomorrow = followup({ endsAt: iso(NOW + 24 * HOUR), dueDayStart: iso(NOW + 14 * HOUR) })
    expect(actions(tomorrow, assignee)).toEqual(['request_cancel']);
    expect(() => applyFollowupStep(tomorrow, assignee, 'complete', { completionRemarks: 'x' }, NOW)).toThrow(/from its day/);
    // The creator isn't held to the day (they can still mark it failed).
    expect(actions(tomorrow, creator)).toContain('fail');
  });

  it('lets the assignee ask to cancel, and the creator decide', () => {
    const asked = applyFollowupStep(followup(), assignee, 'request_cancel', { cancelReason: 'Duplicate' }, NOW);
    expect(asked.patch).toEqual({ status: 'request_cancelation', cancel_reason: 'Duplicate', previous_status: 'follow_up' });
    const pending = followup({ status: 'request_cancelation', previousStatus: 'failed', cancelReason: 'Duplicate' });
    expect(actions(pending, assignee)).toEqual(['withdraw_cancel']);
    expect(actions(pending, creator)).toEqual(['approve_cancel', 'decline_cancel']);
    expect(applyFollowupStep(pending, creator, 'decline_cancel', {}, NOW).patch).toEqual({
      status: 'failed',
      cancel_reason: null,
      previous_status: null,
    });
    expect(applyFollowupStep(pending, creator, 'approve_cancel', {}, NOW).patch.status).toBe('cancelled');
    // Someone who created their own follow-up just cancels it.
    expect(actions(followup({ assigneeId: 'c' }), creator)).toContain('cancel');
    expect(actions(followup({ assigneeId: 'c' }), creator)).not.toContain('request_cancel');
  });

  it('needs each step’s input, and saves a clock failure with the step', () => {
    expect(() => applyFollowupStep(followup(), assignee, 'complete', {}, NOW)).toThrow(/completionRemarks/);
    expect(() => applyFollowupStep(followup(), assignee, 'complete', { failedReason: 'x', completionRemarks: 'y' }, NOW)).toThrow(
      /doesn't take failedReason/,
    );
    const late = applyFollowupStep(followup({ endsAt: iso(NOW - HOUR) }), assignee, 'complete', { completionRemarks: 'Done late' }, NOW);
    expect(late.patch).toEqual({ status: 'completed', completion_remarks: 'Done late' });
    const reason = applyFollowupStep(followup({ status: 'failed', endsAt: iso(NOW - HOUR) }), assignee, 'failed_reason', { failedReason: 'No answer' }, NOW);
    expect(reason.patch).toEqual({ failed_reason: 'No answer' });
  });

  it('reschedules only into the future, clearing the failure', () => {
    const failed = followup({ status: 'failed', endsAt: iso(NOW - HOUR), failedReason: 'Busy' });
    expect(() => applyFollowupStep(failed, creator, 'reschedule', { dueAt: iso(NOW - 1) }, NOW)).toThrow(/future/);
    const step = applyFollowupStep(failed, creator, 'reschedule', { dueAt: iso(NOW + 2 * HOUR) }, NOW);
    expect(step.patch.status).toBe('follow_up');
    expect(step.patch.failed_reason).toBeNull();
    expect(() => applyFollowupStep(failed, assignee, 'reschedule', { dueAt: iso(NOW + HOUR) }, NOW)).toThrow();
  });

  it('lets the creator and the Owner edit and delete', () => {
    expect(canEditFollowup(followup(), creator, NOW)).toBe(true);
    expect(canEditFollowup(followup(), assignee, NOW)).toBe(false);
    expect(canEditFollowup(followup({ status: 'completed' }), owner, NOW)).toBe(false);
    expect(canDeleteFollowup(followup(), creator, NOW)).toBe(true);
    expect(canDeleteFollowup(followup({ status: 'completed' }), creator, NOW)).toBe(false);
    expect(canDeleteFollowup(followup({ status: 'completed' }), owner, NOW)).toBe(true);
    const edit = buildFollowupEdit(followup({ endsAt: iso(NOW - HOUR) }), { dueAt: iso(NOW + HOUR) }, NOW);
    expect(edit.patch.status).toBe('follow_up');
    expect(() => buildFollowupEdit(followup(), { title: 'Call about quote' }, NOW)).toThrow(/Nothing/);
  });

  it('reports No answer for approval, and lets the creator cancel it (Q12)', () => {
    const step = applyFollowupStep(followup(), assignee, 'no_answer', {}, NOW);
    expect(step.patch).toMatchObject({ status: 'completed', outcome: 'no_answer', completion_remarks: null });
    const waiting = followup({ status: 'completed', outcome: 'no_answer' });
    expect(actions(waiting, creator)).toEqual(['approve', 'cancel_no_answer']);
    expect(actions(followup({ status: 'completed' }), creator)).toEqual(['approve']);
    const cancel = applyFollowupStep(waiting, creator, 'cancel_no_answer', {}, NOW);
    expect(cancel.patch).toMatchObject({ status: 'cancelled', cancel_reason: null });
    // Completing normally after a No answer was reopened clears the outcome.
    const done = applyFollowupStep(followup({ outcome: 'no_answer' }), assignee, 'complete', { completionRemarks: 'Spoke' }, NOW);
    expect(done.patch).toMatchObject({ status: 'completed', outcome: null });
  });
});
