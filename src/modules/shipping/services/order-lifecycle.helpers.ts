import {
  CourierShipmentStatus,
  FulfillmentStatus,
  OrderStatus,
  ShipmentStatus,
} from '@prisma/client';

export const TERMINAL_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  OrderStatus.DELIVERED,
  OrderStatus.CANCELLED,
  OrderStatus.REFUNDED,
]);

export const PHYSICAL_DISPATCH_SHIPMENT_STATUSES: ReadonlySet<CourierShipmentStatus> = new Set([
  CourierShipmentStatus.PICKED_UP,
  CourierShipmentStatus.IN_TRANSIT,
  CourierShipmentStatus.OUT_FOR_DELIVERY,
  CourierShipmentStatus.NDR,
  CourierShipmentStatus.DELIVERED,
  CourierShipmentStatus.RTO_INITIATED,
  CourierShipmentStatus.RTO_IN_TRANSIT,
  CourierShipmentStatus.RTO_DELIVERED,
]);

export function mapCourierToLegacyShipmentStatus(status: CourierShipmentStatus): ShipmentStatus {
  switch (status) {
    case CourierShipmentStatus.DELIVERED:
      return ShipmentStatus.DELIVERED;
    case CourierShipmentStatus.IN_TRANSIT:
    case CourierShipmentStatus.OUT_FOR_DELIVERY:
    case CourierShipmentStatus.NDR:
      return ShipmentStatus.IN_TRANSIT;
    case CourierShipmentStatus.PICKED_UP:
      return ShipmentStatus.DISPATCHED;
    case CourierShipmentStatus.MANIFESTED:
    case CourierShipmentStatus.PICKUP_REQUESTED:
      return ShipmentStatus.PACKED;
    case CourierShipmentStatus.RTO_INITIATED:
    case CourierShipmentStatus.RTO_IN_TRANSIT:
    case CourierShipmentStatus.RTO_DELIVERED:
      return ShipmentStatus.RETURNED;
    default:
      return ShipmentStatus.PENDING;
  }
}

/**
 * Pure, authoritative lifecycle derivation across multiple packages.
 * Guarantees:
 * 1. AWB generation (MANIFESTED) -> FulfillmentStatus.SHIPMENT_BOOKED (Order does NOT become SHIPPED).
 * 2. Pickup request (PICKUP_REQUESTED) -> FulfillmentStatus.PICKUP_SCHEDULED (Order does NOT become SHIPPED).
 * 3. Only courier pickup / transit scans -> OrderStatus.SHIPPED.
 * 4. Partial package delivery NEVER marks the entire order DELIVERED.
 * 5. Cancelled shipments are excluded from active AWB & recalculate order back to READY TO SHIP when paid & packed.
 * 6. Terminal CANCELLED / REFUNDED / DELIVERED orders cannot regress from stale tracking events.
 */
export function deriveOrderLifecycleSnapshot(order: any, shipmentsInput?: any[]) {
  const shipments: any[] = Array.isArray(shipmentsInput)
    ? shipmentsInput
    : Array.isArray(order?.shipments)
      ? order.shipments
      : [];

  const activeForward = shipments.filter(
    (s) =>
      s.shipmentType === 'FORWARD' &&
      s.status !== CourierShipmentStatus.CANCELLED &&
      s.status !== CourierShipmentStatus.BOOKING_FAILED,
  );

  const orderedByItem = new Map<string, number>();
  for (const item of order?.items || []) {
    orderedByItem.set(item.id, Number(item.quantity || 0));
  }
  const totalOrderedUnits = Array.from(orderedByItem.values()).reduce((a, b) => a + b, 0);

  const deliveredByItem = new Map<string, number>();
  const bookedByItem = new Map<string, number>();
  const shippedPhysicalByItem = new Map<string, number>();

  for (const s of activeForward) {
    for (const alloc of s.itemAllocations || []) {
      const qty = Number(alloc.quantity || 0);
      bookedByItem.set(alloc.orderItemId, (bookedByItem.get(alloc.orderItemId) || 0) + qty);
      if (PHYSICAL_DISPATCH_SHIPMENT_STATUSES.has(s.status)) {
        shippedPhysicalByItem.set(
          alloc.orderItemId,
          (shippedPhysicalByItem.get(alloc.orderItemId) || 0) + qty,
        );
      }
      if (s.status === CourierShipmentStatus.DELIVERED) {
        deliveredByItem.set(
          alloc.orderItemId,
          (deliveredByItem.get(alloc.orderItemId) || 0) + qty,
        );
      }
    }
  }

  const allOrderedUnitsDelivered =
    totalOrderedUnits > 0 &&
    Array.from(orderedByItem.entries()).every(
      ([itemId, reqQty]) => (deliveredByItem.get(itemId) || 0) >= reqQty,
    );

  const allOrderedUnitsPhysicallyShipped =
    totalOrderedUnits > 0 &&
    Array.from(orderedByItem.entries()).every(
      ([itemId, reqQty]) => (shippedPhysicalByItem.get(itemId) || 0) >= reqQty,
    );

  const latestActiveForward = [...activeForward].reverse()[0] || null;
  const activeAwbShipments = activeForward.filter(
    (s) => Boolean(s.awbNumber) && s.status !== CourierShipmentStatus.CANCELLED,
  );
  const currentActiveAwbShipment = [...activeAwbShipments].reverse()[0] || null;

  // Terminal order lock for CANCELLED / REFUNDED
  if (order?.status === OrderStatus.CANCELLED || order?.status === OrderStatus.REFUNDED) {
    return {
      orderStatus: order.status as OrderStatus,
      fulfillmentStatus: activeForward.some((s) => s.status === CourierShipmentStatus.RTO_DELIVERED)
        ? FulfillmentStatus.RETURNED
        : FulfillmentStatus.CANCELLED,
      activeShipment: currentActiveAwbShipment,
      legacyShipmentSummary: {
        carrier: 'Delhivery B2C Express',
        trackingNumber: null,
        trackingUrl: null,
        shiprocketOrderId: order.shipment?.shiprocketOrderId || null,
        shiprocketShipmentId: null,
        region: order.region || 'PAN_INDIA',
        estimatedDeliveryDays: 'Cancelled',
        status: ShipmentStatus.PENDING,
        shippedAt: null,
        deliveredAt: null,
      },
      allOrderedUnitsDelivered: false,
      hasRemainingAllocatableQty: false,
    };
  }

  // Terminal lock if order is already DELIVERED
  if (order?.status === OrderStatus.DELIVERED || allOrderedUnitsDelivered) {
    const deliveredAt =
      latestActiveForward?.deliveredAt || order?.shipment?.deliveredAt || new Date();
    return {
      orderStatus: OrderStatus.DELIVERED,
      fulfillmentStatus: FulfillmentStatus.DELIVERED,
      activeShipment: currentActiveAwbShipment,
      legacyShipmentSummary: currentActiveAwbShipment
        ? {
            carrier: 'Delhivery B2C Express',
            trackingNumber: currentActiveAwbShipment.awbNumber || null,
            trackingUrl: currentActiveAwbShipment.trackingUrl || null,
            shiprocketOrderId: currentActiveAwbShipment.shipmentReference,
            shiprocketShipmentId: currentActiveAwbShipment.awbNumber || null,
            region: order.region || 'PAN_INDIA',
            estimatedDeliveryDays: 'Delivered',
            status: ShipmentStatus.DELIVERED,
            shippedAt:
              currentActiveAwbShipment.pickedUpAt ||
              order?.shipment?.shippedAt ||
              null,
            deliveredAt,
          }
        : order?.shipment || null,
      allOrderedUnitsDelivered: true,
      hasRemainingAllocatableQty: false,
    };
  }

  const hasRemainingAllocatableQty =
    totalOrderedUnits > 0 &&
    Array.from(orderedByItem.entries()).some(
      ([itemId, reqQty]) => (bookedByItem.get(itemId) || 0) < reqQty,
    );

  // No active forward shipments remain (e.g. shipment was cancelled, or not yet booked)
  if (activeForward.length === 0) {
    const isPaidOrProcessing =
      order?.status === OrderStatus.PAID ||
      order?.status === OrderStatus.PROCESSING ||
      order?.status === OrderStatus.SHIPPED;

    const nextOrderStatus: OrderStatus = isPaidOrProcessing
      ? order?.packingCompleted || order?.status === OrderStatus.SHIPPED
        ? OrderStatus.PROCESSING
        : OrderStatus.PAID
      : (order?.status as OrderStatus) || OrderStatus.PENDING;

    const nextFulfillment = !isPaidOrProcessing
      ? FulfillmentStatus.UNFULFILLED
      : order?.packingCompleted
        ? FulfillmentStatus.PACKED
        : FulfillmentStatus.UNFULFILLED;

    return {
      orderStatus: nextOrderStatus,
      fulfillmentStatus: nextFulfillment,
      activeShipment: null,
      legacyShipmentSummary: {
        carrier: 'Delhivery B2C Express',
        trackingNumber: null,
        trackingUrl: null,
        shiprocketOrderId: null,
        shiprocketShipmentId: null,
        region: order?.region || 'PAN_INDIA',
        estimatedDeliveryDays: '3–5 business days',
        status: order?.packingCompleted ? ShipmentStatus.PACKED : ShipmentStatus.PENDING,
        shippedAt: null,
        deliveredAt: null,
      },
      allOrderedUnitsDelivered: false,
      hasRemainingAllocatableQty,
    };
  }

  // Derive combined fulfillment status from active forward shipments
  const statuses = new Set(activeForward.map((s) => s.status));
  let fulfillmentStatus: FulfillmentStatus;
  let orderStatus: OrderStatus =
    order?.status === OrderStatus.PAID || order?.status === OrderStatus.PENDING
      ? OrderStatus.PROCESSING
      : ((order?.status as OrderStatus) || OrderStatus.PROCESSING);

  if (statuses.has(CourierShipmentStatus.RTO_DELIVERED)) {
    fulfillmentStatus = FulfillmentStatus.RETURNED;
    orderStatus = OrderStatus.PROCESSING;
  } else if (
    statuses.has(CourierShipmentStatus.RTO_INITIATED) ||
    statuses.has(CourierShipmentStatus.RTO_IN_TRANSIT)
  ) {
    fulfillmentStatus = FulfillmentStatus.RTO_INITIATED;
    orderStatus = OrderStatus.SHIPPED;
  } else if (statuses.has(CourierShipmentStatus.NDR)) {
    fulfillmentStatus = FulfillmentStatus.DELIVERY_EXCEPTION;
    orderStatus = OrderStatus.SHIPPED;
  } else if (statuses.has(CourierShipmentStatus.OUT_FOR_DELIVERY)) {
    fulfillmentStatus = FulfillmentStatus.OUT_FOR_DELIVERY;
    orderStatus = OrderStatus.SHIPPED;
  } else if (statuses.has(CourierShipmentStatus.IN_TRANSIT)) {
    fulfillmentStatus = FulfillmentStatus.IN_TRANSIT;
    orderStatus = OrderStatus.SHIPPED;
  } else if (statuses.has(CourierShipmentStatus.PICKED_UP)) {
    fulfillmentStatus = allOrderedUnitsPhysicallyShipped
      ? FulfillmentStatus.SHIPPED
      : FulfillmentStatus.PARTIALLY_SHIPPED;
    orderStatus = OrderStatus.SHIPPED;
  } else if (statuses.has(CourierShipmentStatus.DELIVERED)) {
    // At least one package delivered, others still not delivered -> PARTIALLY_SHIPPED (NEVER full DELIVERED)
    fulfillmentStatus = FulfillmentStatus.PARTIALLY_SHIPPED;
    orderStatus = OrderStatus.SHIPPED;
  } else if (statuses.has(CourierShipmentStatus.PICKUP_REQUESTED)) {
    fulfillmentStatus = FulfillmentStatus.PICKUP_SCHEDULED;
    // CRITICAL: Pickup scheduled is NOT physically shipped yet
    if (orderStatus === OrderStatus.SHIPPED) orderStatus = OrderStatus.PROCESSING;
  } else if (statuses.has(CourierShipmentStatus.MANIFESTED)) {
    fulfillmentStatus = FulfillmentStatus.SHIPMENT_BOOKED;
    // CRITICAL: AWB generation (MANIFESTED) is NOT physically shipped yet
    if (orderStatus === OrderStatus.SHIPPED) orderStatus = OrderStatus.PROCESSING;
  } else {
    fulfillmentStatus = order?.packingCompleted
      ? FulfillmentStatus.PACKED
      : FulfillmentStatus.PROCESSING;
    if (orderStatus === OrderStatus.SHIPPED) orderStatus = OrderStatus.PROCESSING;
  }

  const refShipment = currentActiveAwbShipment || latestActiveForward;
  const legacyShipmentSummary = refShipment
    ? {
        carrier: 'Delhivery B2C Express',
        trackingNumber: refShipment.awbNumber || null,
        trackingUrl:
          refShipment.trackingUrl ||
          (refShipment.awbNumber
            ? `https://www.delhivery.com/track-v2/package/${refShipment.awbNumber}`
            : null),
        shiprocketOrderId: refShipment.shipmentReference,
        shiprocketShipmentId: refShipment.awbNumber || null,
        region: order.region || 'PAN_INDIA',
        estimatedDeliveryDays: '3–5 business days',
        status: mapCourierToLegacyShipmentStatus(refShipment.status),
        shippedAt: refShipment.pickedUpAt || null,
        deliveredAt: refShipment.deliveredAt || null,
      }
    : null;

  return {
    orderStatus,
    fulfillmentStatus,
    activeShipment: currentActiveAwbShipment,
    legacyShipmentSummary,
    allOrderedUnitsDelivered: false,
    hasRemainingAllocatableQty,
  };
}

export function buildCustomerFulfillmentLabel(order: any): string {
  const f = order?.fulfillmentStatus as FulfillmentStatus | undefined;
  switch (f) {
    case FulfillmentStatus.DELIVERED:
      return 'Delivered';
    case FulfillmentStatus.OUT_FOR_DELIVERY:
      return 'Out for Delivery';
    case FulfillmentStatus.IN_TRANSIT:
      return 'In Transit';
    case FulfillmentStatus.SHIPPED:
      return 'Shipped';
    case FulfillmentStatus.PARTIALLY_SHIPPED:
      return 'Partially Shipped';
    case FulfillmentStatus.PICKUP_SCHEDULED:
      return 'Pickup Scheduled';
    case FulfillmentStatus.SHIPMENT_BOOKED:
      return 'Shipment Booked';
    case FulfillmentStatus.PACKED:
      return 'Ready to Ship';
    case FulfillmentStatus.PROCESSING:
      return 'Processing';
    case FulfillmentStatus.DELIVERY_EXCEPTION:
      return 'Delivery Exception';
    case FulfillmentStatus.RTO_INITIATED:
      return 'Returning to Warehouse';
    case FulfillmentStatus.RETURNED:
      return 'Returned to Warehouse';
    case FulfillmentStatus.CANCELLED:
      return 'Cancelled';
    default:
      return order?.status === OrderStatus.PAID ? 'Confirmed' : 'Pending';
  }
}
