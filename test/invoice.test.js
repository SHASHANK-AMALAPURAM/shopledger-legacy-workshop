const assert = require('node:assert/strict');
const { test } = require('node:test');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function createMixedSlabOrder() {
  // Match the line shape written by the order route, which omits gstRate.
  const items = [
    { id: 1, sku: 'RICE', name: 'Rice', hsn: '1006', price: 500, qty: 2 },
    { id: 2, sku: 'GHEE', name: 'Ghee', hsn: '0405', price: 1000, qty: 1 }
  ];
  const coupon = 'SAVE10';
  const billed = pricing.computeTotals(items, coupon);
  const db = { orders: [], nextOrderId: 1001 };
  const order = orders.add(db, {
    date: '28/11/2026',
    items,
    coupon,
    subtotal: billed.subtotal,
    discount: billed.discount,
    tax: billed.tax,
    total: billed.total
  });
  return { db, order, billed };
}

test('invoice matches checkout total and discounted GST breakdown for a mixed-slab order', () => {
  const { order } = createMixedSlabOrder();
  const figures = invoice.computeInvoiceFigures(order);
  assert.equal(figures.total, order.total);
  assert.equal(figures.tax, order.tax);
  assert.equal(figures.discount, order.discount);
  assert.deepEqual([figures.cgst, figures.sgst], [78.63, 78.62]);
  assert.deepEqual(figures.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]), [
    [5, 46.25],
    [12, 111]
  ]);
});

test('checkout caps the coupon and applies each HSN rate to its discounted line', () => {
  const { billed, order } = createMixedSlabOrder();
  assert.deepEqual(billed.lines.map(({ gstPercent, discount, taxable, tax }) => ({
    gstPercent, discount, taxable, tax
  })), [
    { gstPercent: 5, discount: 75, taxable: 925, tax: 46.25 },
    { gstPercent: 12, discount: 75, taxable: 925, tax: 111 }
  ]);
  assert.equal(order.subtotal, 2000);
  assert.equal(order.discount, 150);
  assert.equal(order.tax, 157.25);
  assert.equal(order.total, 2007.25);
  assert.equal(billed.cgst, 78.63);
  assert.equal(billed.sgst, 78.62);
});

test('printed invoice shows billed GST and total without a mismatch warning', () => {
  const { order } = createMixedSlabOrder();
  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td[^>]*>₹157\.25/);
  assert.match(html, /Invoice Total<\/td><td[^>]*>₹2007\.25/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('printed invoice still warns when the recorded total differs from current pricing', () => {
  const { order } = createMixedSlabOrder();
  order.total = 2000;
  const html = invoice.render(order);
  assert.match(html, /Accountant Reconciliation Notice/);
  assert.match(html, /recorded total \(₹2000\.00\).*\+₹7\.25/);
});

test('reconciliation reports a match for an order billed with current checkout pricing', () => {
  const { db, order } = createMixedSlabOrder();
  assert.deepEqual(reports.getGstReconciliation(db), {
    totalChecked: 1,
    mismatchCount: 0,
    totalDelta: 0,
    rows: [{
      orderId: order.id,
      date: order.date,
      customer: 'Walk-in',
      coupon: 'SAVE10',
      ledgerSubtotal: 2000,
      ledgerDiscount: 150,
      ledgerTax: 157.25,
      ledgerTotal: 2007.25,
      invoiceDiscount: 150,
      invoiceTax: 157.25,
      invoiceTotal: 2007.25,
      delta: 0,
      matched: true
    }]
  });
});

test('invoice interprets a decimal GST override the same way as checkout', () => {
  const items = [{ name: 'Rice', price: 100, qty: 1, gstRate: 0.05 }];
  const billed = pricing.computeTotals(items, '');
  const figures = invoice.computeInvoiceFigures({ items });
  assert.equal(billed.tax, 5);
  assert.equal(billed.total, 105);
  assert.equal(figures.rows[0].gstPercent, 5);
  assert.equal(figures.tax, 5);
  assert.equal(figures.cgst, 2.5);
  assert.equal(figures.sgst, 2.5);
  assert.equal(figures.total, 105);
});

test('invoice adds rounded line GST the same way as checkout', () => {
  const items = [
    { name: 'First line', price: 0.03, qty: 1 },
    { name: 'Second line', price: 0.03, qty: 1 }
  ];
  const billed = pricing.computeTotals(items, '');
  const figures = invoice.computeInvoiceFigures({ items });
  assert.deepEqual(figures.rows.map(({ lineTax }) => lineTax), [0.01, 0.01]);
  assert.equal(billed.tax, 0.02);
  assert.equal(billed.total, 0.08);
  assert.equal(figures.tax, 0.02);
  assert.equal(figures.total, 0.08);
});
