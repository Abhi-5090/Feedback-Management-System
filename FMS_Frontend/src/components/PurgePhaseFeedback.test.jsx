import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, test, expect, vi, beforeEach } from 'vitest';

const purgePhase = vi.fn();
vi.mock('../api/endpoints.js', () => ({ BatchesAPI: { purgePhase: (...a) => purgePhase(...a) } }));
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('./Toast.jsx', () => ({ useToast: () => toast }));

let scope = { phase: 'nov', label: 'November', isAll: false };
vi.mock('../phase/PhaseScope.jsx', () => ({ usePhaseScope: () => scope }));

const PurgePhaseFeedback = (await import('./PurgePhaseFeedback.jsx')).default;

/** The server answers a preview by refusing and naming the count. */
const refusesWith = (n) =>
  Object.assign(new Error(`Type ${n} to confirm. That is how many anonymous responses will be destroyed.`), {
    code: 'CONFIRM_REQUIRED',
  });

let user;
const mount = (props = {}) =>
  render(<PurgePhaseFeedback batchId="b1" batchName="Cohort A" isOpen={false} {...props} />);

beforeEach(() => {
  user = userEvent.setup();
  scope = { phase: 'nov', label: 'November', isAll: false };
  purgePhase.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe('when it is offered at all', () => {
  test('NOT while "All phases" is showing', async () => {
    /* The button would read as "delete what is on screen" and mean "delete
       everything this cohort ever collected", and nobody clicking it would
       suspect the difference. */
    scope = { phase: '', label: 'All phases', isAll: true };
    mount();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
  });

  test('named after the phase it will delete', () => {
    mount();
    expect(screen.getByRole('button', { name: /Delete November feedback/i })).toBeInTheDocument();
  });
});

describe('the dialog', () => {
  test('states the cost before asking for anything', async () => {
    purgePhase.mockRejectedValue(refusesWith(42));
    mount();
    await user.click(screen.getByRole('button', { name: /delete november/i }));
    const dialog = within(await screen.findByRole('dialog'));
    /* "42" appears twice on purpose — the headline count and the string to
       type back — so the query has to say which it means. */
    expect(await dialog.findByText('anonymous responses')).toBeInTheDocument();
    expect(dialog.getAllByText('42').length).toBeGreaterThan(0);
    expect(dialog.getByText(/nobody to ask again/i)).toBeInTheDocument();
  });

  test('opening it writes nothing', async () => {
    /* The preview is a deliberately-refused request, so the count can be
       shown without anything being destroyed to find it out. */
    purgePhase.mockRejectedValue(refusesWith(42));
    mount();
    await user.click(screen.getByRole('button', { name: /delete november/i }));
    await waitFor(() => expect(purgePhase).toHaveBeenCalled());
    expect(purgePhase.mock.calls[0][1].confirm).toBe('__preview__');
  });

  test('the count must be typed back before it will submit', async () => {
    purgePhase.mockRejectedValue(refusesWith(42));
    mount();
    await user.click(screen.getByRole('button', { name: /delete november/i }));
    const dialog = within(await screen.findByRole('dialog'));
    const submit = await dialog.findByRole('button', { name: /delete 42 responses/i });
    expect(submit).toBeDisabled();

    const field = dialog.getByLabelText(/type .* to confirm/i);
    fireEvent.change(field, { target: { value: '41' } });
    expect(submit).toBeDisabled();

    fireEvent.change(field, { target: { value: '42' } });
    await waitFor(() => expect(submit).toBeEnabled());
  });

  test('confirming sends the phase, and reports what went', async () => {
    purgePhase.mockRejectedValueOnce(refusesWith(42));
    mount();
    await user.click(screen.getByRole('button', { name: /delete november/i }));
    const dialog = within(await screen.findByRole('dialog'));
    await dialog.findByRole('button', { name: /delete 42 responses/i });

    fireEvent.change(dialog.getByLabelText(/type .* to confirm/i), { target: { value: '42' } });
    purgePhase.mockResolvedValueOnce({ deleted: 42, phaseName: 'November' });
    await user.click(dialog.getByRole('button', { name: /delete 42 responses/i }));

    await waitFor(() =>
      expect(purgePhase).toHaveBeenLastCalledWith('b1', expect.objectContaining({ phase: 'nov', confirm: '42' }))
    );
    expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/42 responses from November deleted/));
  });

  test('says there is nothing to delete rather than offering a dead button', async () => {
    purgePhase.mockResolvedValue({ deleted: 0 });
    mount();
    await user.click(screen.getByRole('button', { name: /delete november/i }));
    expect(await screen.findByText(/no November feedback/i)).toBeInTheDocument();
  });

  test('an open cohort is told to lock first, not shown a confirm box', async () => {
    /* Deleting mid-collection races the responses arriving as you read it. */
    purgePhase.mockRejectedValue(Object.assign(new Error('Lock the cohort first'), { code: 'STILL_OPEN' }));
    mount({ isOpen: true });
    await user.click(screen.getByRole('button', { name: /delete november/i }));
    expect(await screen.findByText(/Lock the cohort first/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/type .* to confirm/i)).not.toBeInTheDocument();
  });

  test('a single subject says so, so the scope is never ambiguous', async () => {
    purgePhase.mockRejectedValue(refusesWith(7));
    mount({ classId: 'c1', className: 'Coding' });
    await user.click(screen.getByRole('button', { name: /delete november/i }));
    expect(await screen.findByText(/Coding in Cohort A/)).toBeInTheDocument();
  });
});
