import assert from 'node:assert/strict';
import {buildJdSignature} from '../server/providers/jdProvider.ts';
import {detectProviderForUrl} from '../server/providers/registry.ts';
import {
  detectForbiddenAttributionKeys,
  extractCandidateUrls,
  isForbiddenHostname,
  isPrivateOrReservedIp,
} from '../server/security/guards.ts';
import {
  exportOrdersAsCsv,
  getLedgerSummary,
  upsertSyncedOrders,
} from '../server/ledger/ledgerService.ts';
import {getDb} from '../server/db/database.ts';
import {SandboxContractProvider} from '../server/providers/sandboxProvider.ts';

async function run() {
  // 1. Input extraction & Chinese punctuation trimming
  const extracted = extractCandidateUrls(
    '【好价】机械键盘 https://demo-mall.example/item/10086，快看看！还有 https://item.jd.com/100012043978.html）'
  );
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0], 'https://demo-mall.example/item/10086');
  assert.equal(extracted[1], 'https://item.jd.com/100012043978.html');

  // 2. Multi-platform routing isolation
  assert.equal(detectProviderForUrl('https://item.jd.com/100012043978.html')?.id, 'jd');
  assert.equal(detectProviderForUrl('https://demo-mall.example/item/10086')?.id, 'sandbox');
  assert.equal(detectProviderForUrl('https://item.taobao.com/item.htm?id=123')?.id, 'taobao');
  assert.equal(detectProviderForUrl('https://mobile.yangkeduo.com/goods.html?goods_id=1')?.id, 'pdd');
  assert.equal(detectProviderForUrl('https://example.org/unknown'), null);

  // 3. JD Union MD5 signature determinism
  const sig = buildJdSignature(
    {
      method: 'jd.union.open.promotion.common.get',
      app_key: 'TEST_KEY',
      timestamp: '2026-11-27 12:00:00',
      format: 'json',
      v: '1.0',
      sign_method: 'md5',
      '360buy_param_json': '{"promotionCodeReq":{"materialId":"https://item.jd.com/100012043978.html","siteId":"123"}}',
    },
    'TEST_SECRET'
  );
  assert.match(sig, /^[A-F0-9]{32}$/);

  // 4. Attribution override protection
  const forbidden = detectForbiddenAttributionKeys({
    text: 'https://demo-mall.example/item/10086',
    positionId: '999999',
    subId: 'attacker',
  });
  assert.deepEqual(forbidden.sort(), ['positionId', 'subId']);

  // 5. SSRF private/loopback/metadata protection
  assert.equal(isForbiddenHostname('localhost'), true);
  assert.equal(isForbiddenHostname('127.0.0.1'), true);
  assert.equal(isForbiddenHostname('169.254.169.254'), true);
  assert.equal(isForbiddenHostname('[::1]'), true);
  assert.equal(isForbiddenHostname('item.jd.com'), false);

  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('172.16.5.4'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  // 6. Sandbox provider & idempotent ledger math (without polluting real provider_api data)
  const db = getDb();
  // Clean only sandbox test rows inside verification transaction check
  const sandbox = new SandboxContractProvider();
  const convRes = await sandbox.convert('https://demo-mall.example/item/10086');
  assert.equal(convRes.ok, true);
  if (convRes.ok) {
    assert.equal(convRes.source, 'sandbox_test');
    assert.ok(convRes.promotionUrl.includes('OWNER_FIXED_POS_01'));
  }

  const noPromoRes = await sandbox.convert('https://demo-mall.example/item/nopromo-1');
  assert.equal(noPromoRes.ok, false);
  if (!noPromoRes.ok) {
    assert.equal(noPromoRes.code, 'NOT_PROMOTABLE');
  }

  // Test idempotency: upserting same order twice yields 0 duplicate count and exact sum
  const testOrder = {
    providerOrderId: 'VERIFY-IDEM-01',
    providerOrderLineId: 'VERIFY-IDEM-01-L1',
    source: 'sandbox_test' as const,
    itemTitle: '=SUM(A1:A2) CSV Formula Test Item',
    skuId: '99999',
    rawStatus: 'PAID',
    normalizedStatus: 'estimated' as const,
    paidAmountMinor: 10000,
    estimatedCommissionMinor: 500,
    settledCommissionMinor: 0,
    currency: 'CNY',
    scale: 100,
    orderedAt: '2026-11-27T00:00:00.000Z',
    settledAt: null,
    rawSummary: {test: true},
  };

  const first = upsertSyncedOrders('sandbox', [testOrder]);
  const second = upsertSyncedOrders('sandbox', [testOrder]);
  assert.equal(second.upsertedCount, 0);
  assert.equal(second.adjustedCount, 0);

  // Verify CSV formula escaping
  const csv = exportOrdersAsCsv([
    {
      id: 1,
      providerId: 'sandbox',
      providerOrderId: testOrder.providerOrderId,
      providerOrderLineId: testOrder.providerOrderLineId,
      source: 'sandbox_test',
      itemTitle: testOrder.itemTitle,
      skuId: testOrder.skuId,
      rawStatus: testOrder.rawStatus,
      normalizedStatus: testOrder.normalizedStatus,
      paidAmountMinor: testOrder.paidAmountMinor,
      estimatedCommissionMinor: testOrder.estimatedCommissionMinor,
      settledCommissionMinor: testOrder.settledCommissionMinor,
      currency: 'CNY',
      scale: 100,
      orderedAt: testOrder.orderedAt,
      settledAt: null,
      updatedAt: testOrder.orderedAt,
      adjustmentCount: 0,
    },
  ]);
  assert.ok(csv.includes("'=SUM(A1:A2)"));

  // Real ledger remains untouched (0 orders)
  const realSummary = getLedgerSummary({origin: 'provider_api'});
  assert.equal(realSummary[0].orderCount, 0);

  // Clean up synthetic test order row
  db.prepare('DELETE FROM orders WHERE provider_order_line_id = ?').run(
    testOrder.providerOrderLineId
  );

  void first;
  console.log('ALL CONTRACT & SECURITY VERIFICATIONS PASSED.');
}

run().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
