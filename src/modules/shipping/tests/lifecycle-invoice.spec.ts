import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  CancellationState,
  CourierShipmentStatus,
  FulfillmentStatus,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ShippingRegion,
  UserRole,
} from '@prisma/client';
import { deriveOrderLifecycleSnapshot } from '../services/order-lifecycle.helpers';
import { OrderLifecycleService } from '../services/order-lifecycle.service';
import { ShipmentsService } from '../services/shipments.service';
import { TrackingService } from '../services/tracking.service';
import { PickupsService } from '../services/pickups.service';
import { InvoiceService } from '../../orders/invoice.service';

describe('Order Lifecycle, Cancellation Reconciliation, Tracking Sync & Invoice Suite', () => {
  const adminActor = {
    sub: 'admin_1',
    adminId: 'admin_1',
    email: 'admin@santharisingh.com',
    fullName: 'Ops Admin',
    role: UserRole.SUPER_ADMIN,
  };

  function makePaidOrder(overrides: Record<string, any> = {}): any {
    return {
      id: 'ord_1',
      orderNumber: 'SA-100001-TEST',
      userId: 'cust_1',
      customerName: 'Riya Verma',
      customerEmail: 'riya@example.com',
      customerPhone: '9876543210',
      region: ShippingRegion.PAN_INDIA,
      status: OrderStatus.PAID,
      fulfillmentStatus: FulfillmentStatus.UNFULFILLED,
      paymentMethod: PaymentMethod.RAZORPAY,
      subtotalAmount: 5499,
      discountAmount: 0,
      shippingAmount: 0,
      totalAmount: 5499,
      currency: 'INR',
      packingCompleted: false,
      cancellationStatus: CancellationState.NONE,
      inventoryRestoredAt: null,
      invoice: null,
      activities: [],
      shippingAddress: {
        line1: '101 Lotus Lane',
        city: 'Pune',
        state: 'Maharashtra',
        postalCode: '411001',
        country: 'India',
      },
      items: [
        {
          id: 'oi_1',
          productId: 'prod_1',
          variantId: 'var_30',
          productName: 'Yakrit Medh Mukti Tablets',
          variantTitle: '30-Day Complete Course',
          sku: 'SA-YMM-30',
          unitPrice: 5499,
          quantity: 1,
          totalPrice: 5499,
        },
      ],
      payments: [
        {
          id: 'pay_1',
          status: PaymentStatus.CAPTURED,
          providerPaymentId: 'pay_rzp_12345',
          amount: 5499,
          verifiedAt: new Date('2026-12-20T10:00:00Z'),
          refundedAt: null,
        },
      ],
      shipments: [],
      returnRequests: [],
      createdAt: new Date('2026-12-20T10:00:00Z'),
      updatedAt: new Date('2026-12-20T10:00:00Z'),
      ...overrides,
    };
  }

  it('keeps order in PROCESSING (not SHIPPED) on MANIFESTED AWB generation and PICKUP_REQUESTED', () => {
    const baseOrder = makePaidOrder({
      status: OrderStatus.PROCESSING,
      packingCompleted: true,
    });

    const afterAwb = deriveOrderLifecycleSnapshot(baseOrder, [
      {
        id: 'shp_1',
        shipmentType: 'FORWARD',
        shipmentReference: 'SA-100001-TEST-S1',
        awbNumber: 'DEL123456789',
        status: CourierShipmentStatus.MANIFESTED,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
    ]);
    expect(afterAwb.orderStatus).toBe(OrderStatus.PROCESSING);
    expect(afterAwb.fulfillmentStatus).toBe(FulfillmentStatus.SHIPMENT_BOOKED);

    const afterPickupSchedule = deriveOrderLifecycleSnapshot(baseOrder, [
      {
        id: 'shp_1',
        shipmentType: 'FORWARD',
        shipmentReference: 'SA-100001-TEST-S1',
        awbNumber: 'DEL123456789',
        status: CourierShipmentStatus.PICKUP_REQUESTED,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
    ]);
    expect(afterPickupSchedule.orderStatus).toBe(OrderStatus.PROCESSING);
    expect(afterPickupSchedule.fulfillmentStatus).toBe(FulfillmentStatus.PICKUP_SCHEDULED);

    const afterPhysicalPickup = deriveOrderLifecycleSnapshot(baseOrder, [
      {
        id: 'shp_1',
        shipmentType: 'FORWARD',
        shipmentReference: 'SA-100001-TEST-S1',
        awbNumber: 'DEL123456789',
        status: CourierShipmentStatus.PICKED_UP,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
    ]);
    expect(afterPhysicalPickup.orderStatus).toBe(OrderStatus.SHIPPED);
    expect(afterPhysicalPickup.fulfillmentStatus).toBe(FulfillmentStatus.SHIPPED);
  });

  it('aggregates multiple shipments safely and never marks partial delivery as full DELIVERED', () => {
    const multiQtyOrder = makePaidOrder({
      status: OrderStatus.PROCESSING,
      packingCompleted: true,
      items: [
        {
          id: 'oi_1',
          productId: 'prod_1',
          variantId: 'var_30',
          productName: 'Yakrit Medh Mukti Tablets',
          variantTitle: '30-Day Complete Course',
          sku: 'SA-YMM-30',
          unitPrice: 5499,
          quantity: 2,
          totalPrice: 10998,
        },
      ],
    });

    const partialDeliveredInTransit = deriveOrderLifecycleSnapshot(multiQtyOrder, [
      {
        id: 'shp_1',
        shipmentType: 'FORWARD',
        awbNumber: 'AWB1',
        status: CourierShipmentStatus.DELIVERED,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
      {
        id: 'shp_2',
        shipmentType: 'FORWARD',
        awbNumber: 'AWB2',
        status: CourierShipmentStatus.IN_TRANSIT,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
    ]);
    expect(partialDeliveredInTransit.orderStatus).toBe(OrderStatus.SHIPPED);
    expect(partialDeliveredInTransit.fulfillmentStatus).toBe(FulfillmentStatus.IN_TRANSIT);
    expect(partialDeliveredInTransit.allOrderedUnitsDelivered).toBe(false);

    const partialDeliveredManifested = deriveOrderLifecycleSnapshot(multiQtyOrder, [
      {
        id: 'shp_1',
        shipmentType: 'FORWARD',
        awbNumber: 'AWB1',
        status: CourierShipmentStatus.DELIVERED,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
      {
        id: 'shp_2',
        shipmentType: 'FORWARD',
        awbNumber: 'AWB2',
        status: CourierShipmentStatus.MANIFESTED,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
    ]);
    expect(partialDeliveredManifested.orderStatus).toBe(OrderStatus.SHIPPED);
    expect(partialDeliveredManifested.fulfillmentStatus).toBe(FulfillmentStatus.PARTIALLY_SHIPPED);
    expect(partialDeliveredManifested.allOrderedUnitsDelivered).toBe(false);

    const bothDelivered = deriveOrderLifecycleSnapshot(multiQtyOrder, [
      {
        id: 'shp_1',
        shipmentType: 'FORWARD',
        awbNumber: 'AWB1',
        status: CourierShipmentStatus.DELIVERED,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
      {
        id: 'shp_2',
        shipmentType: 'FORWARD',
        awbNumber: 'AWB2',
        status: CourierShipmentStatus.DELIVERED,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
    ]);
    expect(bothDelivered.orderStatus).toBe(OrderStatus.DELIVERED);
    expect(bothDelivered.fulfillmentStatus).toBe(FulfillmentStatus.DELIVERED);
    expect(bothDelivered.allOrderedUnitsDelivered).toBe(true);
  });

  it('clears stale active AWB and returns order to READY TO SHIP when shipment is cancelled (never cancelling paid order)', () => {
    const buggyOrder = makePaidOrder({
      status: OrderStatus.SHIPPED,
      packingCompleted: true,
      shipment: { trackingNumber: 'STALE_AWB_999', status: 'DISPATCHED' },
    });

    const reconciled = deriveOrderLifecycleSnapshot(buggyOrder, [
      {
        id: 'shp_cancelled',
        shipmentType: 'FORWARD',
        awbNumber: 'STALE_AWB_999',
        status: CourierShipmentStatus.CANCELLED,
        itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
      },
    ]);

    expect(reconciled.orderStatus).toBe(OrderStatus.PROCESSING);
    expect(reconciled.fulfillmentStatus).toBe(FulfillmentStatus.PACKED);
    expect(reconciled.activeShipment).toBeNull();
    expect(reconciled.legacyShipmentSummary?.trackingNumber).toBeNull();
    expect(reconciled.hasRemainingAllocatableQty).toBe(true);
  });

  it('rejects unrestricted generic status mutations and terminal Delivered/Cancelled overrides', async () => {
    const deliveredOrder = makePaidOrder({ status: OrderStatus.DELIVERED });
    const cancelledOrder = makePaidOrder({ status: OrderStatus.CANCELLED });
    const paidOrder = makePaidOrder({ status: OrderStatus.PAID });

    const repo: any = {
      getOrderWithDetails: async (id: string) =>
        id === 'del' ? deliveredOrder : id === 'can' ? cancelledOrder : paidOrder,
    };
    const prisma: any = {
      order: { update: jest.fn(async ({ data }) => ({ ...paidOrder, ...data })) },
    };
    const audit: any = { log: jest.fn(async () => undefined) };

    const lifecycle = new OrderLifecycleService(
      prisma,
      repo,
      {} as any,
      {} as any,
      audit,
    );

    await expect(
      lifecycle.handleRestrictedLegacyStatusUpdate('del', OrderStatus.PROCESSING, adminActor),
    ).rejects.toThrow(BadRequestException);

    await expect(
      lifecycle.handleRestrictedLegacyStatusUpdate('can', OrderStatus.PAID, adminActor),
    ).rejects.toThrow(BadRequestException);

    // Reject manual SHIPPED jump on paid order
    await expect(
      lifecycle.handleRestrictedLegacyStatusUpdate('paid', OrderStatus.SHIPPED, adminActor),
    ).rejects.toThrow(BadRequestException);

    // Valid transition PAID -> PROCESSING works
    const started = await lifecycle.handleRestrictedLegacyStatusUpdate(
      'paid',
      OrderStatus.PROCESSING,
      adminActor,
    );
    expect(started.status).toBe(OrderStatus.PROCESSING);
  });

  it('handles separated Shipment Cancellation pending uncertainty without false success', async () => {
    const ord = makePaidOrder({
      status: OrderStatus.PROCESSING,
      packingCompleted: true,
      shipments: [
        {
          id: 'shp_1',
          shipmentType: 'FORWARD',
          shipmentReference: 'SA-100001-TEST-S1',
          awbNumber: 'DEL88888',
          status: CourierShipmentStatus.MANIFESTED,
          itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
        },
      ],
    });

    const repo: any = {
      findShipmentGlobally: async () => ({
        order: ord,
        shipment: ord.shipments[0],
        shipmentIndex: 0,
      }),
      saveOrderShipments: jest.fn(async (_id: string, list: any[]) => {
        ord.shipments = list;
        return ord;
      }),
    };
    const delhivery: any = {
      hasApiToken: true,
      cancelShipment: jest.fn(async () => {
        throw new Error('Gateway Timeout 504');
      }),
    };
    const audit: any = { log: jest.fn(async () => undefined) };

    const shipmentsSvc = new ShipmentsService(
      repo,
      delhivery,
      {} as any,
      {} as any,
      {} as any,
      audit,
      {} as any,
    );

    await expect(shipmentsSvc.cancelShipment('shp_1', 'Customer changed address', adminActor)).rejects.toThrow(
      BadRequestException,
    );
    // Must remain CANCELLATION_PENDING rather than cancelled!
    expect(ord.shipments[0].status).toBe(CourierShipmentStatus.CANCELLATION_PENDING);
  });

  it('cancels full Order safely, cancels pre-pickup AWB, restores inventory once, and blocks DELIVERED cancellation', async () => {
    const ord = makePaidOrder({
      status: OrderStatus.PROCESSING,
      packingCompleted: true,
      shipments: [
        {
          id: 'shp_1',
          shipmentType: 'FORWARD',
          shipmentReference: 'SA-100001-TEST-S1',
          awbNumber: 'DEL77777',
          status: CourierShipmentStatus.MANIFESTED,
          itemAllocations: [{ orderItemId: 'oi_1', quantity: 1 }],
        },
      ],
    });

    const delhivery: any = {
      hasApiToken: true,
      cancelShipment: jest.fn(async () => ({ success: true })),
    };
    const inventory: any = {
      restockCommittedTx: jest.fn(async () => undefined),
      releaseReservedStockTx: jest.fn(async () => undefined),
    };
    const repo: any = {
      getOrderWithDetails: async (id: string) => (id === 'ord_del' ? makePaidOrder({ status: OrderStatus.DELIVERED }) : ord),
    };
    const prisma: any = {
      order: { update: jest.fn(async ({ data }) => Object.assign(ord, data)) },
      payment: { update: jest.fn(async () => undefined) },
      $transaction: async (fn: any) => fn(prisma),
    };
    const audit: any = { log: jest.fn(async () => undefined) };

    const lifecycle = new OrderLifecycleService(prisma, repo, inventory, delhivery, audit);

    await expect(
      lifecycle.cancelOrder('ord_del', { reason: 'Late request' }, adminActor),
    ).rejects.toThrow(BadRequestException);

    const res = await lifecycle.cancelOrder('ord_1', { reason: 'Customer cancelled', initiateRefund: true }, adminActor);
    expect(res.order.status).toBe(OrderStatus.CANCELLED);
    expect(res.order.fulfillmentStatus).toBe(FulfillmentStatus.CANCELLED);
    expect(delhivery.cancelShipment).toHaveBeenCalledWith('DEL77777');
    expect(inventory.restockCommittedTx).toHaveBeenCalledTimes(1);
    expect(prisma.payment.update).toHaveBeenCalledTimes(1);

    // Calling cancelOrder again is idempotent and does NOT duplicate restock or refund
    const second = await lifecycle.cancelOrder('ord_1', { reason: 'Retry' }, adminActor);
    expect(second.alreadyCancelled).toBe(true);
    expect(inventory.restockCommittedTx).toHaveBeenCalledTimes(1);
    expect(prisma.payment.update).toHaveBeenCalledTimes(1);
  });

  it('prevents stale tracking webhook/sync events from regressing terminal DELIVERED/CANCELLED status', async () => {
    const deliveredOrd = makePaidOrder({
      status: OrderStatus.DELIVERED,
      shipments: [
        {
          id: 'shp_1',
          shipmentType: 'FORWARD',
          awbNumber: 'DEL111',
          status: CourierShipmentStatus.DELIVERED,
          trackingEvents: [],
          ndrCases: [],
        },
      ],
    });

    const repo: any = {
      saveOrderShipments: jest.fn(async (_id, list) => {
        deliveredOrd.shipments = list;
        return deliveredOrd;
      }),
      getShippingSettings: async () => ({ customerNotifications: false }),
    };

    const tracking = new TrackingService(repo, {} as any, {} as any);
    const updated = await tracking.applyTrackingPayloadToOrderShipment(
      deliveredOrd,
      0,
      {
        awbNumber: 'DEL111',
        currentStatus: CourierShipmentStatus.IN_TRANSIT,
        rawStatus: 'In Transit',
        events: [
          {
            rawStatus: 'In Transit',
            mappedStatus: CourierShipmentStatus.IN_TRANSIT,
            location: 'Jaipur',
            eventTime: new Date('2026-12-20T12:00:00Z'),
            isKnown: true,
            isNdr: false,
            isRto: false,
          },
        ],
        isNdr: false,
        isRto: false,
      } as any,
      'WEBHOOK',
    );

    expect(updated.status).toBe(CourierShipmentStatus.DELIVERED);
  });

  it('generates idempotent sequential invoices, real A4 PDF buffer, and protects customer invoice access', async () => {
    const ord = makePaidOrder();
    let counter = 0;

    const prisma: any = {
      order: {
        findFirst: jest.fn(async () => ord),
        update: jest.fn(async ({ data }) => {
          ord.invoice = data.invoice.set;
          return ord;
        }),
      },
      product: {
        findMany: jest.fn(async () => [{ id: 'prod_1', hsnCode: '30049011', gstRate: 12 }]),
      },
      adminSettings: {
        upsert: jest.fn(async () => {
          counter += 1;
          return {
            id: 'default',
            storeName: 'Santhari Ayurveda',
            businessLegalName: 'Santhari Ayurveda Pvt Ltd',
            businessGstin: '07AABCS1429B1ZS',
            businessState: 'Delhi',
            invoicePrefix: 'SA-INV',
            invoiceCounter: counter,
          };
        }),
      },
    };
    const config: any = { get: () => 'unit-test-jwt-secret' };
    const invoices = new InvoiceService(prisma, config);

    const first = await invoices.getOrGenerateInvoice('ord_1');
    expect(first.invoice.invoiceNumber).toBe('SA-INV-2026-00001');
    expect(first.invoice.taxConfigured).toBe(true);
    expect(first.invoice.igstAmount).toBeGreaterThan(0); // Delhi -> Maharashtra IGST

    // Repeated call MUST reuse persisted snapshot without incrementing counter
    const second = await invoices.getOrGenerateInvoice('ord_1');
    expect(second.invoice.invoiceNumber).toBe('SA-INV-2026-00001');
    expect(counter).toBe(1);

    // PDF stream succeeds and starts with %PDF-
    const pdf = await invoices.generateInvoicePdfBuffer('ord_1');
    expect(pdf.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Ownership protection
    expect(() => invoices.verifyOrderAccess(ord, undefined, undefined)).toThrow(ForbiddenException);
    expect(() =>
      invoices.verifyOrderAccess(ord, undefined, {
        sub: 'stranger',
        email: 'stranger@example.com',
        role: UserRole.CUSTOMER,
        fullName: 'Stranger',
      }),
    ).toThrow(ForbiddenException);
    expect(() =>
      invoices.verifyOrderAccess(ord, undefined, {
        sub: 'cust_1',
        email: 'riya@example.com',
        role: UserRole.CUSTOMER,
        fullName: 'Riya',
      }),
    ).not.toThrow();
  });

  it('validates Asia/Kolkata pickup dates and labels preferred operating slots honestly', async () => {
    const repo: any = {
      listWarehouses: async () => [
        {
          id: 'wh-delhi-main',
          displayName: 'Delhi Main Warehouse',
          warehouseCode: 'DELHI_MAIN',
          registeredName: 'SANT HARI SINGH B2C',
          address: 'New Delhi',
          pincode: '110053',
          isDefaultPickup: true,
          isActive: true,
        },
      ],
      listPickups: async () => [],
    };
    const pickups = new PickupsService(repo, {} as any, { log: jest.fn() } as any);

    const slotsRes = await pickups.getPickupSlots('wh-delhi-main', '2027-01-15');
    expect(slotsRes.timezone).toBe('Asia/Kolkata');
    expect(slotsRes.slotAvailabilityMode).toBe('CONFIGURED_PREFERRED');
    expect(slotsRes.slots.length).toBeGreaterThan(0);

    await expect(
      pickups.createConsolidatedPickup(
        {
          warehouseId: 'wh-delhi-main',
          pickupDate: '2020-01-01',
          pickupTime: '14:00:00',
        },
        adminActor,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('surfaces Delhivery wallet balance 400 reason clearly instead of generic HTTP 400', async () => {
    const { DelhiveryClient } = await import('../providers/delhivery/delhivery.client');
    const mockConfig: any = {
      get: (k: string) =>
        ({
          DELHIVERY_ENV: 'production',
          DELHIVERY_API_TOKEN: 'dummy_token',
          DELHIVERY_ENABLED: true,
        })[k],
    };
    const mockRepo: any = { createApiLog: jest.fn(async () => undefined) };
    const client = new DelhiveryClient(mockConfig, mockRepo);

    const origFetch = global.fetch;
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      text: async () =>
        JSON.stringify({
          prepaid: 'Client wallet balance is 457.99 which is less than 500.0',
        }),
    })) as any;

    try {
      await expect(
        client.requestPickup({
          pickupLocation: 'SANT HARI SINGH B2C',
          pickupDate: '2027-01-15',
          pickupTime: '16:00:00',
          expectedPackageCount: 1,
        }),
      ).rejects.toThrow(/Client wallet balance is 457\.99 which is less than 500\.0/);
    } finally {
      global.fetch = origFetch;
    }
  });
});
