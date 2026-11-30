import { useEffect, useState } from 'react';
import { BatchesAPI } from '../api/endpoints.js';
import { usePhaseScope } from '../phase/PhaseScope.jsx';
import { useToast } from './Toast.jsx';
import Modal from './Modal.jsx';
import Icon from './Icon.jsx';

/**
 * Delete one phase's feedback for this cohort.
 *
 * ONLY OFFERED WHEN A PHASE IS SELECTED. With "All phases" showing, the
 * button would read as "delete what is on screen" and mean "delete
 * everything this cohort has ever collected" — and the person clicking it
 * would have no reason to suspect the difference. The control appears when
 * its scope is unambiguous and is absent the rest of the time.
 *
 * What it destroys is anonymous: there is no author to ask again and no
 * export that reconstructs it. So the dialog states the cost in the units
 * that matter — responses, and how many carried written comments — and asks
 * for the number to be typed back rather than offering a button to nod at.
 */
export default function PurgePhaseFeedback({ batchId, batchName, isOpen, classId, className, onPurged }) {
  const { phase, label, isAll } = usePhaseScope();
  const toast = useToast();

  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(null);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);

  /* Asking for the count with no confirmation is how the dialog learns what
     it is about to destroy: the server answers 0-deleted and reports the
     number, so nothing is written by opening the dialog. */
  useEffect(() => {
    if (!open) { setPreview(null); setConfirm(''); return; }
    BatchesAPI.purgePhase(batchId, { phase, classId, confirm: '__preview__' })
      .then((r) => setPreview({ responses: r.deleted || 0, empty: true }))
      .catch((e) => {
        const m = /Type (\d+) to confirm/.exec(e.message || '');
        if (m) setPreview({ responses: Number(m[1]) });
        else if (e.code === 'STILL_OPEN') setPreview({ blocked: 'open' });
        else setPreview({ error: e.message });
      });
  }, [open, batchId, phase, classId]);

  if (isAll) return null;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await BatchesAPI.purgePhase(batchId, { phase, classId, confirm });
      toast.success(
        res.deleted
          ? `${res.deleted} response${res.deleted === 1 ? '' : 's'} from ${res.phaseName} deleted`
          : 'There was nothing to delete'
      );
      setOpen(false);
      onPurged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const n = preview?.responses ?? 0;
  const scopeLine = className
    ? `${className} in ${batchName}`
    : `every subject in ${batchName}`;

  return (
    <>
      <button
        type="button"
        className="btn-ghost !py-2 text-xs text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
        onClick={() => setOpen(true)}
      >
        <Icon name="trash" size={15} />
        Delete {label} feedback
      </button>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={`Delete ${label} feedback?`}
        description="This cannot be undone."
      >
        {preview?.blocked === 'open' || isOpen ? (
          <div className="space-y-4">
            <p className="rounded-xl border border-amber-500/30 bg-amber-500/[0.07] p-3.5 text-sm leading-relaxed text-ink">
              <strong>Lock the cohort first.</strong> It is still collecting, and deleting now would
              race the responses arriving as you read this.
            </p>
            <div className="flex justify-end">
              <button className="btn-ghost" onClick={() => setOpen(false)}>Close</button>
            </div>
          </div>
        ) : preview?.error ? (
          <div className="space-y-4">
            <p className="text-sm text-muted">{preview.error}</p>
            <div className="flex justify-end">
              <button className="btn-ghost" onClick={() => setOpen(false)}>Close</button>
            </div>
          </div>
        ) : !preview ? (
          <p className="py-6 text-center text-sm text-muted">Checking what is there…</p>
        ) : n === 0 ? (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-muted">
              There is no {label} feedback in {scopeLine} to delete.
            </p>
            <div className="flex justify-end">
              <button className="btn-ghost" onClick={() => setOpen(false)}>Close</button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] p-3.5">
              <p className="tnum text-display-sm leading-none text-ink">{n.toLocaleString()}</p>
              <p className="mt-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
                anonymous responses
              </p>
              <p className="mt-2.5 text-xs leading-relaxed text-ink">
                From <strong>{label}</strong>, covering {scopeLine}. Students answered these
                anonymously — there is nobody to ask again, and no export that brings them back.
              </p>
            </div>

            <div>
              <label className="label" htmlFor="purge-confirm">
                Type <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[11px] text-ink">{n}</code> to confirm
              </label>
              <input
                id="purge-confirm"
                className="input"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="off"
                inputMode="numeric"
                placeholder={String(n)}
              />
              <p className="hint">Other phases in this cohort are not touched.</p>
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
              <button
                type="submit"
                className="btn-primary !bg-rose-600 hover:!bg-rose-700"
                disabled={busy || confirm.trim() !== String(n)}
              >
                {busy ? 'Deleting…' : `Delete ${n} responses`}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
