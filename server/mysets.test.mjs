import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';

process.env.NODE_ENV = 'test';

const {
  buildGenerationOwnerFilter,
  isGenerationOwner,
  buildGenerationIdFilter,
  sortUserGenerations,
  deduplicateGenerations,
} = await import('./index.mjs');

test('buildGenerationOwnerFilter enforces ownership for ultra/canViewAllAssets on mutations', () => {
  const ultraUser = { _id: '507f1f77bcf86cd799439011', email: 'User@Example.com', tier: 'ultra', canViewAllAssets: true };
  const filter = buildGenerationOwnerFilter(ultraUser);
  assert.ok(filter && Array.isArray(filter.$or));
  assert.equal(filter.$or.some((c) => c.userId === '507f1f77bcf86cd799439011'), true);
  assert.equal(filter.$or.some((c) => c.userId instanceof ObjectId), true);
  const emailClause = filter.$or.find((c) => c.userEmail instanceof RegExp);
  assert.ok(emailClause);
  assert.equal(emailClause.userEmail.test('user@example.com'), true);
  assert.equal(filter.$or.some((c) => c.userId?.$in), false);

  assert.equal(buildGenerationOwnerFilter({ isAdmin: true }), null);
  assert.equal(buildGenerationOwnerFilter({ role: 'admin' }), null);
  assert.equal(buildGenerationOwnerFilter(ultraUser, { allowViewAll: true }), null);
});

test('isGenerationOwner rejects unowned items and ultra/canViewAllAssets for non-admins', () => {
  const ultraUser = { _id: 'u1', email: 'a@b.com', tier: 'ultra', canViewAllAssets: true };
  assert.equal(isGenerationOwner({ id: 'g1' }, ultraUser), false);
  assert.equal(isGenerationOwner({ id: 'g2', userId: 'u2', userEmail: 'other@b.com' }, ultraUser), false);
  assert.equal(isGenerationOwner({ id: 'g3', userEmail: 'A@B.COM' }, ultraUser), true);
  assert.equal(isGenerationOwner({ id: 'g4', userId: 'u1' }, ultraUser), true);
  assert.equal(isGenerationOwner({ id: 'g5', userId: 'u2' }, { role: 'admin' }), true);
});

test('buildGenerationIdFilter supports single and batch id/jobId/_id ObjectId', () => {
  const oid = '507f1f77bcf86cd799439011';
  const single = buildGenerationIdFilter(oid);
  assert.equal(single.$or.length, 3);
  assert.deepEqual(single.$or[0], { id: oid });
  assert.deepEqual(single.$or[1], { jobId: oid });
  assert.equal(single.$or[2]._id instanceof ObjectId, true);

  const batch = buildGenerationIdFilter(['gen-1', oid]);
  assert.equal(batch.$or.length, 3);
  assert.deepEqual(batch.$or[0], { id: { $in: ['gen-1', oid] } });
  assert.deepEqual(batch.$or[1], { jobId: { $in: ['gen-1', oid] } });
  assert.equal(batch.$or[2]._id.$in.length, 1);
  assert.equal(batch.$or[2]._id.$in[0] instanceof ObjectId, true);
});

test('sortUserGenerations puts recent un-reordered items first, keeps sortOrder order, and ignores updatedAt on rename', () => {
  const items = [
    { id: 'older-renamed', createdAt: 1000, updatedAt: 999999 },
    { id: 'newer', createdAt: 2000, updatedAt: 2000 },
    { id: 'pinned-second', sortOrder: 1, createdAt: 500 },
    { id: 'pinned-first', sortOrder: 0, createdAt: 100 },
  ];
  const sorted = sortUserGenerations(items).map((i) => i.id);
  assert.deepEqual(sorted, ['newer', 'older-renamed', 'pinned-first', 'pinned-second']);
});

test('deduplicateGenerations does not force isEdited on isManualUpload items', () => {
  const out = deduplicateGenerations([
    { id: 'up-1', isManualUpload: true, url: '/uploads/1.png' },
    { id: 'ed-1', isEdited: true, url: '/generated/1.png' },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].isEdited, undefined);
  assert.equal(out[1].isEdited, true);
});
