import { CourierShipmentStatus } from '@prisma/client';
import {
  ForwardBookingInput,
  NormalizedScanEvent,
  NormalizedTrackingPayload,
  ReverseBookingInput,
} from '../courier.interface';
import { DelhiveryTrackingResponse } from './delhivery.types';

/**
 * Strip sensitive PII/tokens before saving request or response diagnostics to ShippingApiLog.
 */
export function maskSensitiveShippingData(input: any): any {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') {
    return input.length > 350 ? `${input.slice(0, 350)}...[truncated]` : input;
  }
  if (Array.isArray(input)) {
    return input.slice(0, 10).map((item) => maskSensitiveShippingData(item));
  }
  if (typeof input === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
      const kl = k.toLowerCase();
      if (kl.includes('token') || kl.includes('secret') || kl.includes('authorization')) {
        out[k] = '[REDACTED]';
      } else if (kl === 'phone' || kl === 'customerphone' || kl === 'contactphone') {
        const s = String(v || '');
        out[k] = s.length >= 4 ? `******${s.slice(-4)}` : '****';
      } else if (kl === 'add' || kl === 'address' || kl === 'return_add') {
        const s = String(v || '');
        out[k] = s.length > 24 ? `${s.slice(0, 20)}...` : s;
      } else if (kl === 'email' || kl === 'contactemail') {
        const s = String(v || '');
        const parts = s.split('@');
        out[k] = parts.length === 2 ? `${parts[0].slice(0, 2)}***@${parts[1]}` : '***';
      } else {
        out[k] = maskSensitiveShippingData(v);
      }
    }
    return out;
  }
  return input;
}

/**
 * Map official Delhivery Scan Status + StatusType + Instructions into normalized internal lifecycle.
 * Unknown statuses stay explicitly unmapped -> EXCEPTION while preserving raw status text for inspection.
 */
export function mapDelhiveryScanToStatus(params: {
  status?: string | null;
  statusType?: string | null;
  statusCode?: string | null;
  instructions?: string | null;
}): {
  mappedStatus: CourierShipmentStatus;
  isKnown: boolean;
  isNdr: boolean;
  isRto: boolean;
} {
  const s = (params.status || '').trim().toLowerCase();
  const st = (params.statusType || '').trim().toUpperCase();
  const instr = (params.instructions || '').trim().toLowerCase();

  // Explicit RTO types / text
  if (st === 'RT' || s.includes('rto') || s.includes('return to origin')) {
    if (s.includes('delivered') || s.includes('closed') || instr.includes('rto delivered')) {
      return { mappedStatus: CourierShipmentStatus.RTO_DELIVERED, isKnown: true, isNdr: false, isRto: true };
    }
    if (s.includes('in transit') || s.includes('dispatched') || s.includes('reached')) {
      return { mappedStatus: CourierShipmentStatus.RTO_IN_TRANSIT, isKnown: true, isNdr: false, isRto: true };
    }
    return { mappedStatus: CourierShipmentStatus.RTO_INITIATED, isKnown: true, isNdr: false, isRto: true };
  }

  // Cancelled
  if (s.includes('cancel') || st === 'CN') {
    return { mappedStatus: CourierShipmentStatus.CANCELLED, isKnown: true, isNdr: false, isRto: false };
  }

  // Delivered
  if (s === 'delivered' || (st === 'DL' && !s.includes('rto'))) {
    return { mappedStatus: CourierShipmentStatus.DELIVERED, isKnown: true, isNdr: false, isRto: false };
  }

  // Out For Delivery
  if (s.includes('out for delivery') || s === 'dispatched' && instr.includes('out for delivery')) {
    return { mappedStatus: CourierShipmentStatus.OUT_FOR_DELIVERY, isKnown: true, isNdr: false, isRto: false };
  }

  // NDR / Undelivered Pending
  if (
    s === 'pending' &&
    (instr.includes('consignee') ||
      instr.includes('unsuccessful') ||
      instr.includes('door closed') ||
      instr.includes('refused') ||
      instr.includes('reattempt') ||
      instr.includes('not available') ||
      instr.includes('incomplete address') ||
      instr.includes('otp'))
  ) {
    return { mappedStatus: CourierShipmentStatus.NDR, isKnown: true, isNdr: true, isRto: false };
  }

  if (s.includes('not delivered') || s.includes('undelivered') || st === 'UD' && s.includes('ndr')) {
    return { mappedStatus: CourierShipmentStatus.NDR, isKnown: true, isNdr: true, isRto: false };
  }

  // Picked up / In transit / Manifested
  if (s.includes('in transit') || s.includes('dispatched') || s.includes('bag') || s.includes('reached')) {
    return { mappedStatus: CourierShipmentStatus.IN_TRANSIT, isKnown: true, isNdr: false, isRto: false };
  }

  if (s.includes('picked up') || s.includes('pickup done') || st === 'PK') {
    return { mappedStatus: CourierShipmentStatus.PICKED_UP, isKnown: true, isNdr: false, isRto: false };
  }

  if (s.includes('manifest') || s === 'not picked' || st === 'UD') {
    return { mappedStatus: CourierShipmentStatus.MANIFESTED, isKnown: true, isNdr: false, isRto: false };
  }

  if (!s) {
    return { mappedStatus: CourierShipmentStatus.MANIFESTED, isKnown: false, isNdr: false, isRto: false };
  }

  return { mappedStatus: CourierShipmentStatus.EXCEPTION, isKnown: false, isNdr: false, isRto: false };
}

/**
 * Mandatory Delhivery Forward Prepaid CMU payload:
 * - payment_mode: "Prepaid"
 * - cod_amount: "0"
 * - country: "India"
 */
export function buildForwardManifestData(input: ForwardBookingInput) {
  const fullAddress = [input.customerAddressLine1, input.customerAddressLine2]
    .map((v) => (v || '').trim())
    .filter(Boolean)
    .join(', ');

  return {
    shipments: [
      {
        name: input.customerName,
        add: fullAddress,
        pin: input.customerPincode,
        city: input.customerCity,
        state: input.customerState,
        country: 'India',
        phone: input.customerPhone,
        order: input.shipmentReference,
        payment_mode: 'Prepaid',
        cod_amount: '0',
        total_amount: String(Number(input.totalAmount.toFixed(2))),
        order_date: input.orderDateIso,
        products_desc: input.productsDescription,
        quantity: String(input.itemsCount),
        weight: String(Math.max(1, Math.round(input.weightGrams))),
        shipment_length: String(input.lengthCm),
        shipment_width: String(input.widthCm),
        shipment_height: String(input.heightCm),
        shipping_mode: input.shippingMode,
        address_type: 'home',
        return_add: input.returnAddress,
        return_city: input.returnCity,
        return_state: input.returnState,
        return_pin: input.returnPincode,
        return_country: 'India',
        return_phone: input.returnPhone,
        seller_name: input.sellerName || 'Santhari Ayurveda',
        seller_add: input.sellerAddress || input.returnAddress,
        seller_gst_tin: input.sellerGstTin || '',
        seller_inv: input.orderNumber,
      },
    ],
    pickup_location: {
      name: input.pickupWarehouseName,
    },
  };
}

/**
 * Reverse Pickup (RVP) CMU payload:
 * Uses `payment_mode: "Pickup"` per Delhivery reverse pickup specification rather than forcing Forward `Prepaid`.
 */
export function buildReverseManifestData(input: ReverseBookingInput) {
  const customerPickupAddr = [input.customerAddressLine1, input.customerAddressLine2]
    .map((v) => (v || '').trim())
    .filter(Boolean)
    .join(', ');

  return {
    shipments: [
      {
        name: input.customerName,
        add: customerPickupAddr,
        pin: input.customerPincode,
        city: input.customerCity,
        state: input.customerState,
        country: 'India',
        phone: input.customerPhone,
        order: input.shipmentReference,
        payment_mode: 'Pickup',
        cod_amount: '0',
        total_amount: String(Number(input.declaredValue.toFixed(2))),
        order_date: input.orderDateIso,
        products_desc: input.productsDescription,
        quantity: String(input.itemsCount),
        weight: String(Math.max(1, Math.round(input.weightGrams))),
        shipment_length: String(input.lengthCm),
        shipment_width: String(input.widthCm),
        shipment_height: String(input.heightCm),
        shipping_mode: input.shippingMode,
        return_name: input.returnWarehouseName,
        return_add: input.returnAddress,
        return_city: input.returnCity,
        return_state: input.returnState,
        return_pin: input.returnPincode,
        return_country: 'India',
        return_phone: input.returnPhone,
      },
    ],
    pickup_location: {
      name: input.returnWarehouseName,
    },
  };
}

export function normalizeTrackingResponse(raw: DelhiveryTrackingResponse): NormalizedTrackingPayload[] {
  const entries = Array.isArray(raw?.ShipmentData) ? raw.ShipmentData : [];
  return entries
    .map((entry) => entry?.Shipment)
    .filter((s): s is NonNullable<typeof s> => Boolean(s?.AWB))
    .map((s) => {
      const top = s.Status || {};
      const mappedTop = mapDelhiveryScanToStatus({
        status: top.Status,
        statusType: top.StatusType,
        statusCode: top.StatusCode,
        instructions: top.Instructions,
      });

      const scans: NormalizedScanEvent[] = (Array.isArray(s.Scans) ? s.Scans : [])
        .map((sc) => sc?.ScanDetail)
        .filter((d): d is NonNullable<typeof d> => Boolean(d))
        .map((d) => {
          const m = mapDelhiveryScanToStatus({
            status: d.Scan,
            statusType: d.ScanType,
            statusCode: d.StatusCode,
            instructions: d.Instructions,
          });
          return {
            rawStatus: d.Scan || 'UNKNOWN',
            rawStatusCode: d.StatusCode || d.ScanType || null,
            mappedStatus: m.mappedStatus,
            location: d.ScannedLocation || null,
            instructions: d.Instructions || null,
            eventTime: d.ScanDateTime ? new Date(d.ScanDateTime) : new Date(),
            isKnown: m.isKnown,
            isNdr: m.isNdr,
            isRto: m.isRto,
            rawPayload: d,
          };
        });

      const hasNdrScan = mappedTop.isNdr || scans.some((e) => e.isNdr);
      const hasRtoScan = mappedTop.isRto || scans.some((e) => e.isRto);

      return {
        awbNumber: String(s.AWB),
        referenceNo: s.ReferenceNo || null,
        currentStatus: mappedTop.mappedStatus,
        rawStatus: top.Status || null,
        rawStatusCode: top.StatusCode || top.StatusType || null,
        lastLocation: top.StatusLocation || scans[scans.length - 1]?.location || null,
        instructions: top.Instructions || null,
        pickupDate: s.PickUpDate ? new Date(s.PickUpDate) : null,
        deliveredDate: s.DeliveryDate ? new Date(s.DeliveryDate) : null,
        dispatchCount: Number(s.DispatchCount || 0),
        isNdr: hasNdrScan,
        isRto: hasRtoScan,
        events: scans,
        rawPayload: s,
      };
    });
}
