import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInstanceIds, buildSharePayload } from '../src/share.mjs';

test('normalizeInstanceIds gộp trùng và bỏ rỗng', () => {
  assert.deepEqual(normalizeInstanceIds([1, '2', 2, '', null]), ['1', '2']);
  assert.deepEqual(normalizeInstanceIds('3, 4,3'), ['3', '4']);
  assert.deepEqual(normalizeInstanceIds(), []);
});

test('buildSharePayload share hết thời gian còn lại', () => {
  assert.deepEqual(buildSharePayload({ instanceIds: '1,2' }), {
    instanceIds: '1,2',
    shareInterval: '',
    durationType: 'REMAINING',
  });
});

test('buildSharePayload share theo giờ (shareInterval = giây)', () => {
  assert.deepEqual(buildSharePayload({ instanceIds: ['1'], hours: 12 }), {
    instanceIds: '1',
    shareInterval: '43200',
    durationType: 'CUSTOM',
  });
});

test('buildSharePayload share thẳng cho account nhận', () => {
  const p = buildSharePayload({ instanceIds: '9', hours: 3, receiverAccount: 'acct-1' });
  assert.equal(p.beShareAcctNo, 'acct-1');
  assert.equal(p.shareInterval, '10800');
});

test('buildSharePayload cần instanceId', () => {
  assert.throws(() => buildSharePayload({ instanceIds: [] }), /instanceId/);
});
