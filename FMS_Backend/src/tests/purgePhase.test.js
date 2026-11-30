/**
 * Deleting one phase's feedback from one cohort.
 *
 * This destroys anonymous testimony: no author to ask again, no export that
 * reconstructs it. The tests that matter most here are the ones asserting
 * what it REFUSES, and that what it does delete is exactly what was asked
 * for — a purge that takes one response too many is unrecoverable.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import {
  startTestDB, stopTestDB, resetDB, seedBasics, makeTrainer, makeClass, makeBatch,
  feedbackBody, fullRatings, makeBrowser, loginToken, ADMIN_PASSWORD, TRAINER_PASSWORD,
  startTestServer, stopTestServer, target,
} from './helpers.js';
import { Phase } from '../models/Phase.js';
import { Feedback } from '../models/Feedback.js';
import { Batch } from '../models/Batch.js';
import { DeviceLock } from '../models/DeviceLock.js';
import { AuditLog } from '../models/AuditLog.js';
import { runUnscoped } from '../tenancy/tenantContext.js';

jest.setTimeout(90_000);

let adminToken, mentor, klass, other, batch, novemberId, octoberId;

beforeAll(async () => { await startTestDB(); startTestServer(); });
afterAll(async () => { stopTestServer(); await stopTestDB(); });

/** n submissions covering every class in the batch. */
async function collect(n) {
  const unlocked = await request(target())
    .post(`/api/batches/${batch._id}/unlock`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ expectedCount: 200 });
  expect(unlocked.status).toBe(200);

  for (let i = 0; i < n; i += 1) {
    const verified = await request(target())
      .post('/api/public/verify-passcode')
      .send({ batchId: String(batch._id), passcode: unlocked.body.passcode });
    const res = await request(target()).post('/api/public/feedback').send(
      await feedbackBody({
        batchId: batch._id,
        classIds: [klass._id, other._id],
        comment: 'A perfectly adequate comment for testing.',
        sessionToken: verified.body.sessionToken,
        fingerprint: `fp-${Math.random()}`,
      })
    );
    expect(res.status).toBe(201);
  }
  await request(target()).post(`/api/batches/${batch._id}/lock`)
    .set('Authorization', `Bearer ${adminToken}`);
}

const purge = (body) =>
  request(target())
    .post(`/api/batches/${batch._id}/feedback/purge`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send(body);

beforeEach(async () => {
  await resetDB();
  await seedBasics();
  adminToken = await loginToken(request, 'admin@test.com', ADMIN_PASSWORD);

  mentor = await makeTrainer('mentor@test.com', 'Mentor One');
  klass = await makeClass(null, 'Coding');
  other = await makeClass(null, 'GenAI');
  batch = await makeBatch({
    name: 'Cohort A',
    classes: [
      { class: klass._id, mainTrainers: [mentor._id], supportTrainers: [] },
      { class: other._id, mainTrainers: [mentor._id], supportTrainers: [] },
    ],
  });

  const october = await Phase.create({
    name: 'October', code: 'oct',
    startsAt: new Date('2026-10-01'), endsAt: new Date('2026-11-01'), status: 'closed',
  });
  const november = await Phase.create({
    name: 'November', code: 'nov',
    startsAt: new Date('2026-11-01'), endsAt: new Date('2026-12-01'), status: 'open',
  });
  octoberId = String(october._id);
  novemberId = String(november._id);

  /* Two rounds of three students. Each writes TWO rows, one per subject —
     which is what makes the counter arithmetic worth asserting. */
  await collect(3);
  await Feedback.updateMany({}, { $set: { phase: october._id } });
  await collect(3);
  await Feedback.updateMany({ phase: null }, { $set: { phase: november._id } });
});

describe('what it refuses', () => {
  test('without a phase — clearing everything is a different act', async () => {
    const res = await purge({ confirm: '6' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PHASE_REQUIRED');
    expect(await Feedback.countDocuments({})).toBe(12);
  });

  test('while the cohort is still collecting', async () => {
    /* Purging mid-collection races the submissions it is counting. */
    await request(target()).post(`/api/batches/${batch._id}/unlock`)
      .set('Authorization', `Bearer ${adminToken}`).send({ expectedCount: 200 });

    const res = await purge({ phase: novemberId, confirm: '6' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('STILL_OPEN');
    expect(await Feedback.countDocuments({})).toBe(12);
  });

  test('without the count typed back', async () => {
    for (const confirm of ['', 'yes', 'November', '5', '12']) {
      const res = await purge({ phase: novemberId, confirm });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('CONFIRM_REQUIRED');
    }
    expect(await Feedback.countDocuments({})).toBe(12);
  });

  test('the refusal names the number, so it can be acted on', async () => {
    const res = await purge({ phase: novemberId, confirm: 'wrong' });
    expect(res.body.error).toMatch(/Type 6 to confirm/);
  });

  test('a mentor cannot purge anything', async () => {
    const mentorToken = await loginToken(request, 'mentor@test.com', TRAINER_PASSWORD);
    const res = await request(target())
      .post(`/api/batches/${batch._id}/feedback/purge`)
      .set('Authorization', `Bearer ${mentorToken}`)
      .send({ phase: novemberId, confirm: '6' });
    expect(res.status).toBe(403);
    expect(await Feedback.countDocuments({})).toBe(12);
  });
});

describe('what it deletes', () => {
  test('exactly the phase asked for, and nothing else', async () => {
    const res = await purge({ phase: novemberId, confirm: '6' });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(6);

    expect(await Feedback.countDocuments({ phase: novemberId })).toBe(0);
    /* The other phase is the whole point of scoping this. */
    expect(await Feedback.countDocuments({ phase: octoberId })).toBe(6);
  });

  test('one subject only, when a class is named', async () => {
    const res = await purge({ phase: novemberId, classId: String(klass._id), confirm: '3' });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(3);

    expect(await Feedback.countDocuments({ phase: novemberId, class: klass._id })).toBe(0);
    expect(await Feedback.countDocuments({ phase: novemberId, class: other._id })).toBe(3);
  });

  test('says so plainly when there is nothing to delete', async () => {
    await purge({ phase: novemberId, confirm: '6' });
    const again = await purge({ phase: novemberId, confirm: '6' });
    expect(again.status).toBe(200);
    expect(again.body.deleted).toBe(0);
    expect(again.body.message).toMatch(/no feedback for that phase/i);
  });

  test('another cohort is untouched', async () => {
    const second = await makeBatch({
      name: 'Cohort B',
      classes: [{ class: klass._id, mainTrainers: [mentor._id], supportTrainers: [] }],
    });
    await Feedback.create({
      batch: second._id, class: klass._id, round: 1,
      phase: novemberId,
      comment: 'This cohort must survive the purge of the other one.',
      ratings: await fullRatings(5),
      mainTrainers: [mentor._id], supportTrainers: [],
    });

    await purge({ phase: novemberId, confirm: '6' });
    expect(await Feedback.countDocuments({ batch: second._id })).toBe(1);
  });
});

describe('what it leaves behind', () => {
  test('device locks survive, and the same device can answer the next round', async () => {
    /* They are the record that a round happened, and they do not stand in the
       way of re-collecting: the batch's round counter is mixed into every
       signature, so re-opening produces different hashes.
       
       Driven through a cookie-keeping browser rather than bare requests,
       because a lock is only written when the device signature is reliable —
       and that needs the first-party cookie a real phone would hold. */
    const base = target();
    const browser = makeBrowser(base);

    const opened = await request(target()).post(`/api/batches/${batch._id}/unlock`)
      .set('Authorization', `Bearer ${adminToken}`).send({ expectedCount: 200 });
    const gate = await browser.post('/api/public/verify-passcode', {
      batchId: String(batch._id), passcode: opened.body.passcode,
    });
    const first = await browser.post('/api/public/feedback', await feedbackBody({
      batchId: batch._id, classIds: [klass._id, other._id],
      comment: 'A perfectly adequate comment for testing.',
      sessionToken: gate.body.sessionToken,
      fingerprint: 'one-real-device',
    }));
    expect(first.status).toBe(201);
    await request(target()).post(`/api/batches/${batch._id}/lock`)
      .set('Authorization', `Bearer ${adminToken}`);

    const locks = await DeviceLock.countDocuments({ batch: batch._id });
    expect(locks).toBeGreaterThan(0);

    const count = await Feedback.countDocuments({ batch: batch._id, phase: null });
    await purge({ phase: 'unassigned', confirm: String(count) });

    expect(await DeviceLock.countDocuments({ batch: batch._id })).toBe(locks);

    /* And the same device answers again, because the round moved on. */
    const reopened = await request(target()).post(`/api/batches/${batch._id}/unlock`)
      .set('Authorization', `Bearer ${adminToken}`).send({ expectedCount: 200 });
    const again = makeBrowser(base);
    const gate2 = await again.post('/api/public/verify-passcode', {
      batchId: String(batch._id), passcode: reopened.body.passcode,
    });
    const resubmit = await again.post('/api/public/feedback', await feedbackBody({
      batchId: batch._id, classIds: [klass._id, other._id],
      comment: 'A perfectly adequate comment for testing.',
      sessionToken: gate2.body.sessionToken,
      fingerprint: 'one-real-device',
    }));
    expect(resubmit.status).toBe(201);
  });

  test("the cohort's counter describes students, not rows", async () => {
    /* Two subjects means two rows per student, so subtracting rows would
       overstate the loss. It is recomputed from what remains. */
    await purge({ phase: novemberId, confirm: '6' });
    const after = await Batch.findById(batch._id).lean();
    expect(after.submittedCount).toBe(0); // the current round was November's
  });

  test('an audit entry records what was destroyed', async () => {
    /* Afterwards there is nothing left to count, so the number has to be
       captured before the delete or it cannot be verified at all. */
    await purge({ phase: novemberId, confirm: '6' });
    await new Promise((r) => setTimeout(r, 150));

    const entry = await runUnscoped(() =>
      AuditLog.findOne({ action: 'feedback.purge_phase' }).lean()
    );
    expect(entry).toBeTruthy();
    expect(entry.entityName).toBe('Cohort A');
    expect(entry.meta.responses).toBe(6);
    expect(entry.meta.phaseName).toBe('November');
    expect(entry.meta.withComments).toBe(6);
  });
});
