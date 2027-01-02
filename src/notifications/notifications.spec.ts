import { FOLLOWUP_ACTIONS } from '../calendar/followup-rules.js';
import { TASK_ACTIONS } from '../calendar/task-workflow.js';
import { FOLLOWUP_STEP_TITLES, TASK_STEP_TITLES, workNotices } from './calendar-notices.js';
import { NotificationsPolicy } from './notifications.policy.js';
import { NotificationsService } from './notifications.service.js';
import { AVAILABLE_SWITCHES } from './notifications.sql.js';

const actor = { user: { id: 'u1' }, tenant: { id: 't1' } } as never;

function make(repo: Record<string, unknown>) {
  const tenantDb = { run: vi.fn((_: string, fn: (tx: unknown) => unknown) => Promise.resolve(fn({}))) };
  return { service: new NotificationsService(tenantDb as never, repo as never), tenantDb };
}

describe('notification wording', () => {
  it('has a title for every task and follow-up step', () => {
    expect(Object.keys(TASK_STEP_TITLES).sort()).toEqual([...new Set(TASK_ACTIONS)].sort());
    expect(Object.keys(FOLLOWUP_STEP_TITLES).sort()).toEqual([...FOLLOWUP_ACTIONS].sort());
  });

  it('tells nobody about an edit that changes neither the person nor the time', () => {
    const edit = { type: 'task' as const, step: null, reason: null, reassigned: false, moved: false };
    expect(workNotices(edit, 'u1')).toBeNull();
    expect(workNotices({ ...edit, moved: true }, 'u1')).not.toBeNull();
    expect(workNotices({ ...edit, reassigned: true }, 'u1')).not.toBeNull();
  });
});

describe('NotificationsService', () => {
  it('lists every available switch, on unless it was turned off', async () => {
    const { service } = make({
      switches: vi.fn().mockResolvedValue([
        { key: 'tasks.status', enabled: false },
        { key: 'tasks.failed', enabled: true },
      ]),
    });
    const { items } = await service.switches(actor);
    expect(items.map((item) => item.key)).toEqual([...AVAILABLE_SWITCHES]);
    expect(items.filter((item) => !item.enabled).map((item) => item.key)).toEqual(['tasks.status']);
  });

  it('refuses a switch that doesn’t exist, or does nothing yet', async () => {
    const setSwitch = vi.fn();
    const { service } = make({ setSwitch });
    await expect(service.setSwitch(actor, 'nope', false)).rejects.toMatchObject({ status: 400 });
    await expect(service.setSwitch(actor, 'meetings.soon', false)).rejects.toMatchObject({ status: 400 });
    expect(setSwitch).not.toHaveBeenCalled();
  });

  it('takes either ids or all, and answers 404 for one that isn’t yours', async () => {
    const { service } = make({ markRead: vi.fn().mockResolvedValue(0), dismiss: vi.fn().mockResolvedValue(false) });
    await expect(service.markManyRead(actor, {})).rejects.toMatchObject({ status: 400 });
    await expect(service.markManyRead(actor, { ids: ['x'], all: true })).rejects.toMatchObject({ status: 400 });
    await expect(service.markManyRead(actor, { all: true })).resolves.toBeUndefined();
    await expect(service.markRead(actor, 'x')).rejects.toMatchObject({ status: 404 });
    await expect(service.dismiss(actor, 'x')).rejects.toMatchObject({ status: 404 });
  });

  it('lets anyone signed in use their inbox, and no guests', () => {
    const policy = new NotificationsPolicy();
    expect(policy.use(actor)).toBe(true);
    expect(policy.use(null)).toBe(false);
  });
});
