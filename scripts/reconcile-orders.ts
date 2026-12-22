/**
 * Read-only by default reconciliation script for Order / Shipment / Fulfillment state consistency.
 * Usage:
 *   npx ts-node scripts/reconcile-orders.ts           # Dry run (read-only report)
 *   npx ts-node scripts/reconcile-orders.ts --apply   # Apply approved corrections
 */
import 'dotenv/config';
import { PrismaClient, ShipmentStatus } from '@prisma/client';
import { deriveOrderLifecycleSnapshot } from '../src/modules/shipping/services/order-lifecycle.helpers';

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();

  const orders = await prisma.order.findMany({
    include: { payments: true },
    orderBy: { createdAt: 'desc' },
  });

  const anomalies: any[] = [];
  let appliedCount = 0;

  for (const order of orders) {
    const lifecycle = deriveOrderLifecycleSnapshot(order, order.shipments || []);
    const staleAwbMismatch =
      lifecycle.activeShipment === null &&
      Boolean(order.shipment?.trackingNumber) &&
      (order.shipments || []).some((s: any) => s.status === 'CANCELLED');

    const statusMismatch = order.status !== lifecycle.orderStatus;
    const fulfillmentMismatch = order.fulfillmentStatus !== lifecycle.fulfillmentStatus;

    if (statusMismatch || fulfillmentMismatch || staleAwbMismatch) {
      const entry = {
        orderId: order.id,
        orderNumber: order.orderNumber,
        currentStatus: order.status,
        expectedStatus: lifecycle.orderStatus,
        currentFulfillment: order.fulfillmentStatus,
        expectedFulfillment: lifecycle.fulfillmentStatus,
        staleAwbCleared: staleAwbMismatch ? order.shipment?.trackingNumber : null,
      };
      anomalies.push(entry);

      if (apply) {
        await prisma.order.update({
          where: { id: order.id },
          data: {
            status: lifecycle.orderStatus,
            fulfillmentStatus: lifecycle.fulfillmentStatus,
            ...(lifecycle.legacyShipmentSummary
              ? { shipment: { set: lifecycle.legacyShipmentSummary as any } }
              : {}),
          },
        });
        appliedCount++;
      }
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: apply ? 'APPLIED' : 'DRY_RUN_READ_ONLY',
        totalOrdersScanned: orders.length,
        anomaliesDetected: anomalies.length,
        appliedCount,
        anomalies,
      },
      null,
      2,
    ),
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
