import 'dotenv/config';
import { PrismaClient, UserRole } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('Cleaning demo/test orders, payments, logs, and old products in MongoDB Atlas...');

  const delPayments = await prisma.payment.deleteMany({});
  const delOrders = await prisma.order.deleteMany({});
  const delCarts = await prisma.cart.deleteMany({});
  const delAudits = await prisma.auditLog.deleteMany({});
  const delSubs = await prisma.newsletterSubscriber.deleteMany({});

  // Delete non-admin test customer accounts created during testing
  const delCustomers = await prisma.user.deleteMany({
    where: { role: UserRole.CUSTOMER },
  });

  // Remove old Brahmi demo product and its variants permanently so ONLY Santhari product remains
  const oldProducts = await prisma.product.findMany({
    where: { slug: { not: 'yakrit-medh-mukti-tablets' } },
    select: { id: true, slug: true },
  });
  for (const op of oldProducts) {
    await prisma.review.deleteMany({ where: { productId: op.id } });
    await prisma.productVariant.deleteMany({ where: { productId: op.id } });
    await prisma.product.delete({ where: { id: op.id } });
  }

  // Also ensure any orphan HB variants are removed and active Santhari variants have 0 reserved stock
  await prisma.productVariant.deleteMany({ where: { sku: { startsWith: 'HB' } } });
  await prisma.productVariant.updateMany({
    data: { reservedQuantity: 0 },
  });

  // Clean admin profile display name in DB
  await prisma.user.updateMany({
    where: { role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] } },
    data: { fullName: 'Santhari Ayurveda Admin' },
  });

  const summary = {
    deletedPayments: delPayments.count,
    deletedOrders: delOrders.count,
    deletedCarts: delCarts.count,
    deletedAuditLogs: delAudits.count,
    deletedSubscribers: delSubs.count,
    deletedTestCustomers: delCustomers.count,
    deletedOldProducts: oldProducts.map((p) => p.slug),
    remainingProducts: await prisma.product.count(),
    remainingOrders: await prisma.order.count(),
    remainingVariants: await prisma.productVariant.count(),
  };

  console.log('Cleanup complete:', JSON.stringify(summary, null, 2));
}

main()
  .catch((e) => {
    console.error('Cleanup failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
