import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import {
  CourierShipmentStatus,
  CourierShippingMode,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ReturnQcResult,
  ReturnResolutionType,
  ShippingRegion,
  UserRole,
} from '@prisma/client';
import { validateEnv } from '../../../config/env.validation';
import { DelhiveryClient } from '../providers/delhivery/delhivery.client';
import { mapDelhiveryScanToStatus } from '../providers/delhivery/delhivery.mapper';
import { LabelsService } from '../services/labels.service';
import { NdrService } from '../services/ndr.service';
import { PickupsService } from '../services/pickups.service';
import { RatesService } from '../services/rates.service';
import { ReturnsService } from '../services/returns.service';
import { RtoService } from '../services/rto.service';
import { ServiceabilityService } from '../services/serviceability.service';
import { ShipmentsService } from '../services/shipments.service';
import { TrackingService } from '../services/tracking.service';
import { WarehousesService } from '../services/warehouses.service';
import { WebhooksService } from '../services/webhooks.service';

describe('Delhivery B2C Logistics Integration Suite (Mocked Provider HTTP)', () => {
  const actor = {
    sub: 'admin_1',
    adminId: 'admin_1',
    email: 'admin@santharisingh.com',
    fullName: 'Ops Admin',
    role: UserRole.SUPER_ADMIN,
  };

  function makeConfig(overrides: Record<string, any> = {}) {
    const defaults: Record<string, any> = {
      DELHIVERY_ENV: 'staging',
      DELHIVERY_API_TOKEN: 'dummy_delhivery_token_for_tests',
      DELHIVERY_CLIENT_NAME: 'SANTHARI_TEST_CLIENT',
      DELHIVERY_ENABLED: true,
      DELHIVERY_MANUAL_BOOKING: true,
      DELHIVERY_AUTO_BOOKING: false,
      DELHIVERY_BULK_BOOKING: true,
      DELHIVERY_REQUIRE_PAYMENT_VERIFIED: true,
      DELHIVERY_REQUIRE_PACKING_COMPLETED: true,
      DELHIVERY_WEBHOOK_ENABLED: true,
      DELHIVERY_WEBHOOK_SECRET: 'test-delhivery-webhook-secret',
      DELHIVERY_NDR_ENABLED: true,
      DELHIVERY_REVERSE_PICKUP_ENABLED: true,
      DELHIVERY_RETURN_QC_ENABLED: true,
      DELHIVERY_API_TIMEOUT_MS: 5000,
      DELHIVERY_MAX_RETRIES: 1,
      DELHIVERY_SERVICEABILITY_CACHE_TTL: 1800,
      JWT_SECRET: 'test-jwt-secret-2026',
      ...overrides,
    };
    return {
      get: (k: string) => defaults[k],
    } as any;
  }

  function buildHarness(configOverrides: Record<string, any> = {}) {
    const config = makeConfig(configOverrides);

    const state: any = {
      orders: new Map<string, any>(),
      warehouses: [
        {
          id: 'wh-delhi-main',
          displayName: 'Delhi Main Warehouse',
          warehouseCode: 'DELHI_MAIN_WAREHOUSE',
          registeredName: 'DELHI_MAIN_WAREHOUSE',
          address:
            'Kh. No. 522-523, Subhash Mohalla, B-14/44/1, Ground Floor, Subhash Vihar, Gali Number 20, New Delhi',
          landmark: 'Eshak Tea Stall',
          city: 'Delhi',
          state: 'Delhi',
          pincode: '110053',
          country: 'India',
          countryCode: 'IN',
          timezone: 'Asia/Kolkata',
          contactName: 'Ops Manager',
          contactPhone: '9811001122',
          contactEmail: 'ops@santharisingh.com',
          returnAddress:
            'Kh. No. 522-523, Subhash Mohalla, B-14/44/1, Ground Floor, Subhash Vihar, Gali Number 20, New Delhi',
          returnCity: 'Delhi',
          returnState: 'Delhi',
          returnPincode: '110053',
          returnCountry: 'India',
          returnPhone: '9811001122',
          isDefaultPickup: true,
          isDefaultReturn: true,
          isActive: true,
          isVerifiedWithProvider: true,
        },
      ],
      pickups: [] as any[],
      pincodeCache: new Map<string, any>(),
      webhooks: new Map<string, any>(),
      apiLogs: [] as any[],
      jobs: new Map<string, any>(),
      restockedCalls: [] as any[],
      refundedPayments: [] as string[],
      shippingSettings: {
        delhiveryEnabled: true,
        manualBookingEnabled: true,
        autoBookingEnabled: false,
        bulkBookingEnabled: true,
        requirePaymentVerified: true,
        requirePackingCompleted: true,
        autoPickupEnabled: false,
        trackingSyncEnabled: true,
        trackingSyncIntervalMins: 15,
        customerNotifications: true,
        ndrManagementEnabled: true,
        reversePickupEnabled: true,
        returnQcEnabled: true,
        returnWindowDays: 7,
        exchangeAllowed: true,
        defaultShippingMode: CourierShippingMode.SURFACE,
        volumetricDivisor: 5000,
        defaultPackageWeightGrams: 250,
        defaultLengthCm: 12,
        defaultWidthCm: 8,
        defaultHeightCm: 8,
        flatShippingFee: 0,
        freeShippingThreshold: 0,
        weightBasedRatePer500g: 0,
        defaultPickupWarehouseId: 'wh-delhi-main',
        defaultReturnWarehouseId: 'wh-delhi-main',
      },
    };

    const seedOrder = (id: string, overrides: Record<string, any> = {}) => {
      const rec = {
        id,
        orderNumber: `SA-${id.toUpperCase()}`,
        userId: 'user_1',
        customerName: 'Aarav Mehta',
        customerEmail: 'aarav@example.com',
        customerPhone: '9876543210',
        region: ShippingRegion.PAN_INDIA,
        status: OrderStatus.PAID,
        paymentMethod: PaymentMethod.RAZORPAY,
        subtotalAmount: 5499,
        discountAmount: 0,
        shippingAmount: 0,
        totalAmount: 5499,
        packingCompleted: true,
        packedAt: new Date(),
        shippingAddress: {
          line1: '24 Linking Road, Bandra West',
          city: 'Mumbai',
          state: 'Maharashtra',
          postalCode: '400050',
          country: 'India',
        },
        items: [
          {
            id: `oi_${id}_1`,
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
        payments: [{ id: `pay_${id}`, status: PaymentStatus.CAPTURED, amount: 5499 }],
        shipments: [],
        returnRequests: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
      };
      state.orders.set(id, rec);
      return rec;
    };

    const repo: any = {
      getAdminSettingsDoc: async () => ({
        id: 'default',
        freeShippingThreshold: 0,
        panIndiaShippingFee: 0,
        warehouses: state.warehouses,
        pickupRequests: state.pickups,
        shippingSettings: state.shippingSettings,
      }),
      getShippingSettings: async () => state.shippingSettings,
      updateShippingSettings: async (patch: any) => {
        state.shippingSettings = { ...state.shippingSettings, ...patch };
        return state.shippingSettings;
      },
      listWarehouses: async () => state.warehouses,
      saveWarehouses: async (list: any[]) => {
        state.warehouses = list;
        return list;
      },
      listPickups: async () => [...state.pickups].reverse(),
      savePickups: async (list: any[]) => {
        state.pickups = list;
        return list;
      },
      getAllOrdersWithShipping: async () => Array.from(state.orders.values()),
      getOrderWithDetails: async (idOrNum: string) =>
        state.orders.get(idOrNum) ||
        Array.from(state.orders.values()).find((o: any) => o.orderNumber === idOrNum) ||
        null,
      saveOrderShipments: async (orderId: string, shipments: any[], patch: any = {}) => {
        const cur = state.orders.get(orderId);
        if (!cur) return null;
        const next = { ...cur, ...patch, shipments };
        state.orders.set(orderId, next);
        return next;
      },
      saveOrderReturns: async (orderId: string, returnRequests: any[]) => {
        const cur = state.orders.get(orderId);
        const next = { ...cur, returnRequests };
        state.orders.set(orderId, next);
        return next;
      },
      findShipmentGlobally: async (idOrRefOrAwb: string) => {
        for (const order of state.orders.values()) {
          const idx = (order.shipments || []).findIndex(
            (s: any) =>
              s.id === idOrRefOrAwb ||
              s.shipmentReference === idOrRefOrAwb ||
              s.awbNumber === idOrRefOrAwb,
          );
          if (idx !== -1) {
            return { order, shipmentIndex: idx, shipment: order.shipments[idx] };
          }
        }
        return null;
      },
      isAwbInUse: async (awb: string, excludeId?: string) => {
        for (const order of state.orders.values()) {
          if ((order.shipments || []).some((s: any) => s.awbNumber === awb && s.id !== excludeId)) {
            return true;
          }
        }
        return false;
      },
      getCachedPincode: async (pin: string) => state.pincodeCache.get(pin) || null,
      setCachedPincode: async (pin: string, d: any) => state.pincodeCache.set(pin, d),
      createApiLog: async (e: any) => state.apiLogs.push(e),
      findWebhookEvent: async (k: string) => state.webhooks.get(k) || null,
      recordWebhookEvent: async (e: any) => state.webhooks.set(e.eventKey, e),
      listJobs: async () => Array.from(state.jobs.values()),
    };

    const mockPrisma: any = {
      payment: {
        update: jest.fn(async ({ where, data }: any) => {
          state.refundedPayments.push(where.id);
          for (const ord of state.orders.values()) {
            const p = (ord.payments || []).find((x: any) => x.id === where.id);
            if (p) Object.assign(p, data);
          }
        }),
      },
      order: {
        update: jest.fn(async ({ where, data }: any) => {
          const ord = state.orders.get(where.id);
          if (ord) Object.assign(ord, data);
          return ord;
        }),
      },
      $transaction: async (fn: any) => fn(mockPrisma),
    };

    const mockInventory: any = {
      restockCommittedTx: jest.fn(async (_tx: any, variantId: string, qty: number, orderId: string) => {
        state.restockedCalls.push({ variantId, qty, orderId });
      }),
    };

    const mockAudit: any = { log: jest.fn(async () => {}) };
    const mockMailer: any = { sendMailSafe: jest.fn(async () => ({ sent: true })) };

    const delhivery = new DelhiveryClient(config, repo);
    const serviceability = new ServiceabilityService(repo, config, delhivery);
    const rates = new RatesService(repo, delhivery);
    const warehouses = new WarehousesService(repo, delhivery, mockAudit);
    const labels = new LabelsService(repo, delhivery);
    const shipments = new ShipmentsService(
      repo,
      delhivery,
      warehouses,
      serviceability,
      rates,
      mockAudit,
      mockMailer,
    );
    const pickups = new PickupsService(repo, delhivery, mockAudit);
    const tracking = new TrackingService(repo, delhivery, mockMailer);
    const webhooks = new WebhooksService(config, repo, tracking);
    const ndr = new NdrService(repo, delhivery, mockAudit);
    const rto = new RtoService(mockPrisma, repo, mockInventory, rates, mockAudit);
    const returns = new ReturnsService(
      mockPrisma,
      repo,
      delhivery,
      warehouses,
      rates,
      mockInventory,
      shipments,
      mockAudit,
    );

    return {
      state,
      seedOrder,
      repo,
      delhivery,
      serviceability,
      rates,
      warehouses,
      labels,
      shipments,
      pickups,
      tracking,
      webhooks,
      ndr,
      rto,
      returns,
    };
  }

  it('rejects COD and International flags in environment validation & shipping rules', () => {
    expect(() =>
      validateEnv({
        MONGO_URI: 'mongodb://localhost/test',
        JWT_SECRET: 'secret_1234',
        JWT_REFRESH_SECRET: 'secret_5678',
        DELHIVERY_COD_ENABLED: 'true',
      }),
    ).toThrow(/COD and International shipping must remain disabled/);

    expect(() =>
      validateEnv({
        MONGO_URI: 'mongodb://localhost/test',
        JWT_SECRET: 'secret_1234',
        JWT_REFRESH_SECRET: 'secret_5678',
        DELHIVERY_INTERNATIONAL_ENABLED: 'true',
      }),
    ).toThrow(/COD and International shipping must remain disabled/);
  });

  it('validates Indian pincodes, distinguishes NSZ/non-serviceable vs API outage, and blocks international addresses', async () => {
    const { serviceability, rates } = buildHarness();
    const origFetch = global.fetch;

    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('filter_codes=400050')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              delivery_codes: [{ postal_code: { pin: 400050, city: 'Mumbai', state_code: 'MH', pre_paid: 'Y', cod: 'Y', pickup: 'Y', remarks: '' } }],
            }),
        } as any;
      }
      if (url.includes('filter_codes=999999')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ delivery_codes: [] }),
        } as any;
      }
      return {
        ok: false,
        status: 503,
        text: async () => JSON.stringify({ message: 'Gateway down' }),
      } as any;
    }) as any;

    try {
      const okRes = await serviceability.checkPincode('400050');
      expect(okRes.prepaidServiceable).toBe(true);
      expect(okRes.city).toBe('Mumbai');

      const badFormat = await serviceability.checkPincode('0012');
      expect(badFormat.serviceable).toBe(false);

      const nonServiceable = await serviceability.checkPincode('999999');
      expect(nonServiceable.serviceable).toBe(false);
      expect(nonServiceable.apiUnavailable).toBeUndefined();

      const outage = await serviceability.checkPincode('560001');
      expect(outage.apiUnavailable).toBe(true);

      await expect(
        serviceability.assertDomesticPrepaidAddress({ country: 'United States', postalCode: '10001' }),
      ).rejects.toThrow(/International shipping is disabled/);

      await expect(
        rates.calculateCustomerShipping({ region: ShippingRegion.INTERNATIONAL, subtotalAfterDiscount: 5499 }),
      ).rejects.toThrow(/International shipping is disabled/);
    } finally {
      global.fetch = origFetch;
    }
  });

  it('enforces paid/packed/warehouse eligibility and forces Prepaid cod_amount=0 India-only CMU manifest + duplicate & timeout reconciliation', async () => {
    const { state, seedOrder, shipments } = buildHarness();
    const origFetch = global.fetch;

    const unpaid = seedOrder('ord_unpaid', {
      status: OrderStatus.AWAITING_PAYMENT,
      payments: [{ id: 'p1', status: PaymentStatus.CREATED }],
    });
    await expect(shipments.bookForwardShipment({ orderId: unpaid.id }, actor)).rejects.toThrow(
      /Payment must be verified/,
    );

    const unpacked = seedOrder('ord_unpacked', { packingCompleted: false });
    await expect(shipments.bookForwardShipment({ orderId: unpacked.id }, actor)).rejects.toThrow(
      /packing must be marked completed/,
    );

    const cancelled = seedOrder('ord_cancelled', { status: OrderStatus.CANCELLED });
    await expect(shipments.bookForwardShipment({ orderId: cancelled.id }, actor)).rejects.toThrow(
      /Cannot book shipment for CANCELLED/,
    );

    const validOrder = seedOrder('ord_ok');
    let capturedCmuJson: any = null;
    let callNum = 0;

    global.fetch = jest.fn(async (url: string, init?: any) => {
      if (url.includes('/c/api/pin-codes/json/')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              delivery_codes: [{ postal_code: { pin: 400050, city: 'Mumbai', state_code: 'MH', pre_paid: 'Y', pickup: 'Y' } }],
            }),
        } as any;
      }
      if (url.includes('/api/kinko/v1/invoice/charges/.json')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify([{ total_amount: 92.5, charged_weight: 250, zone: 'B' }]),
        } as any;
      }
      if (url.includes('/api/cmu/create.json')) {
        callNum++;
        const params = new URLSearchParams(init.body);
        capturedCmuJson = JSON.parse(params.get('data') || '{}');
        if (callNum === 2) {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              success: true,
              upload_wbn: 'UPL123',
              packages: [{ waybill: 'DELH7890001', status: 'Success' }],
            }),
        } as any;
      }
      if (url.includes('/api/v1/packages/json/') && url.includes('ref_ids=')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ShipmentData: [
                {
                  Shipment: {
                    AWB: 'DELH7890002',
                    ReferenceNo: 'SA-ORD_TIMEOUT-S1',
                    Status: { Status: 'Manifested', StatusType: 'UD', StatusLocation: 'Delhi' },
                  },
                },
              ],
            }),
        } as any;
      }
      return { ok: false, status: 404, text: async () => '{}' } as any;
    }) as any;

    try {
      const shp = await shipments.bookForwardShipment(
        { orderId: validOrder.id, weightGrams: 300, lengthCm: 14, widthCm: 9, heightCm: 9 },
        actor,
      );
      expect(shp.awbNumber).toBe('DELH7890001');
      expect(capturedCmuJson.shipments[0].payment_mode).toBe('Prepaid');
      expect(capturedCmuJson.shipments[0].cod_amount).toBe('0');
      expect(capturedCmuJson.shipments[0].country).toBe('India');
      expect(capturedCmuJson.pickup_location.name).toBe('DELHI_MAIN_WAREHOUSE');
      expect(shp.status).toBe(CourierShipmentStatus.MANIFESTED);

      // Duplicate booking on already-allocated quantity rejected
      await expect(shipments.bookForwardShipment({ orderId: validOrder.id }, actor)).rejects.toThrow(
        /already shipped or allocated/,
      );

      // Timeout produces BOOKING_UNKNOWN, blocks blind rebook, and recovers via reconcile
      const timeoutOrd = seedOrder('ord_timeout');
      await expect(shipments.bookForwardShipment({ orderId: timeoutOrd.id }, actor)).rejects.toThrow(
        /timed out/,
      );
      const unknownShp = state.orders.get(timeoutOrd.id).shipments[0];
      expect(unknownShp.status).toBe(CourierShipmentStatus.BOOKING_UNKNOWN);

      await expect(shipments.bookForwardShipment({ orderId: timeoutOrd.id }, actor)).rejects.toThrow(
        ConflictException,
      );

      const reconciled = await shipments.reconcileUnknownShipment(unknownShp.id, actor);
      expect(reconciled.awbNumber).toBe('DELH7890002');
      expect(reconciled.status).toBe(CourierShipmentStatus.MANIFESTED);
    } finally {
      global.fetch = origFetch;
    }
  });

  it('handles bulk booking partial failures, labels, consolidated pickups, tracking out-of-order, webhooks, NDR, RTO guard, and RVP returns', async () => {
    const { state, seedOrder, shipments, labels, pickups, webhooks, ndr, rto, returns } = buildHarness();
    const o1 = seedOrder('ord_b1');
    const o2 = seedOrder('ord_b2', { packingCompleted: false });
    const origFetch = global.fetch;

    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('/c/api/pin-codes/json/')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              delivery_codes: [{ postal_code: { pin: 400050, city: 'Mumbai', pre_paid: 'Y' } }],
            }),
        } as any;
      }
      if (url.includes('/api/kinko/')) {
        return { ok: true, status: 200, text: async () => JSON.stringify([{ total_amount: 85 }]) } as any;
      }
      if (url.includes('/api/cmu/create.json')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              success: true,
              packages: [{ waybill: `AWB_${Math.random().toString().slice(2, 9)}` }],
            }),
        } as any;
      }
      if (url.includes('/api/p/packing_slip')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ packages: [{ pdf_download_link: 'https://delhivery.example/label.pdf' }] }),
        } as any;
      }
      if (url.includes('/fm/request/new/')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ pickup_id: 'PCK-9911', status: 'Success' }),
        } as any;
      }
      if (url.includes('/api/p/update')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ request_id: 'UPL-NDR-55', success: true }),
        } as any;
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'Success' }) } as any;
    }) as any;

    try {
      const bulk = await shipments.bookBulkShipments({ orderIds: [o1.id, o2.id] }, actor);
      expect(bulk.succeededCount).toBe(1);
      expect(bulk.failedCount).toBe(1);

      const shp1 = state.orders.get(o1.id).shipments[0];
      const lbl = await labels.getShipmentLabel(shp1.id, true);
      expect(lbl.pdfUrl).toBe('https://delhivery.example/label.pdf');

      const pck = await pickups.createConsolidatedPickup(
        { warehouseId: 'wh-delhi-main', pickupDate: '2026-12-23', pickupTime: '14:00:00' },
        actor,
      );
      expect(pck.providerPickupId).toBe('PCK-9911');
      // Duplicate pickup rejected
      await expect(
        pickups.createConsolidatedPickup(
          { warehouseId: 'wh-delhi-main', pickupDate: '2026-12-23', pickupTime: '15:00:00' },
          actor,
        ),
      ).rejects.toThrow(/already exists/);

      // Reject invalid webhook secret
      await expect(
        webhooks.ingestDelhiveryWebhook({ 'x-delhivery-webhook-secret': 'wrong' }, { AWB: shp1.awbNumber }),
      ).rejects.toThrow(ForbiddenException);

      // Process NDR webhook
      const ndrHook = await webhooks.ingestDelhiveryWebhook(
        { 'x-delhivery-webhook-secret': 'test-delhivery-webhook-secret' },
        {
          Shipment: {
            AWB: shp1.awbNumber,
            Status: {
              Status: 'Pending',
              StatusType: 'UD',
              StatusLocation: 'Mumbai Hub',
              Instructions: 'Consignee not available / door closed',
              StatusDateTime: '2026-12-24T10:00:00Z',
            },
          },
        },
      );
      expect(ndrHook.mappedStatus).toBe(CourierShipmentStatus.NDR);

      // Duplicate webhook ignored safely
      const dupHook = await webhooks.ingestDelhiveryWebhook(
        { 'x-delhivery-webhook-secret': 'test-delhivery-webhook-secret' },
        {
          Shipment: {
            AWB: shp1.awbNumber,
            Status: {
              Status: 'Pending',
              StatusType: 'UD',
              StatusLocation: 'Mumbai Hub',
              Instructions: 'Consignee not available / door closed',
              StatusDateTime: '2026-12-24T10:00:00Z',
            },
          },
        },
      );
      expect(dupHook.duplicate).toBe(true);

      // Submit NDR reattempt
      const ndrCase = state.orders.get(o1.id).shipments[0].ndrCases[0];
      const ndrAct = await ndr.handleNdrAction(ndrCase.id, { actionType: 'RE-ATTEMPT' }, actor);
      expect(ndrAct.latestUplId).toBe('UPL-NDR-55');

      // Unknown status maps cleanly to EXCEPTION without throwing
      const unknownMap = mapDelhiveryScanToStatus({ status: 'Hub Custom Hold', statusType: 'XX' });
      expect(unknownMap.isKnown).toBe(false);
      expect(unknownMap.mappedStatus).toBe(CourierShipmentStatus.EXCEPTION);

      // RTO receipt + QC + single restock/refund guard
      await rto.receiveAndInspectRto(
        shp1.id,
        {
          packageCondition: 'SEALED_INTACT',
          qcPassed: true,
          restockQty: 2,
          rtoShippingCost: 75,
          restoreInventory: true,
          initiateRefund: true,
        },
        actor,
      );
      expect(state.restockedCalls.length).toBe(1);
      expect(state.refundedPayments.length).toBe(1);

      // Duplicate RTO restock/refund rejected
      await expect(
        rto.receiveAndInspectRto(
          shp1.id,
          { packageCondition: 'SEALED_INTACT', qcPassed: true, restockQty: 1, restoreInventory: true },
          actor,
        ),
      ).rejects.toThrow(/already been restored/);

      // Customer Return + Reverse Pickup (RVP) + QC + Exchange
      const delivOrd = seedOrder('ord_deliv', { status: OrderStatus.DELIVERED });
      state.orders.get(delivOrd.id).shipments = [
        {
          id: 'shp-deliv-1',
          shipmentReference: 'SA-ORD_DELIV-S1',
          shipmentType: 'FORWARD',
          awbNumber: 'DELH_DONE_1',
          status: CourierShipmentStatus.DELIVERED,
          deliveredAt: new Date(),
          itemAllocations: delivOrd.items,
        },
      ];
      const retReq = await returns.createCustomerReturnRequest(
        delivOrd.id,
        { resolutionType: ReturnResolutionType.EXCHANGE, reason: 'Box crushed in transit' },
        { sub: 'user_1', email: 'aarav@example.com', fullName: 'Aarav Mehta', role: UserRole.CUSTOMER },
      );
      await returns.decideReturn(retReq.id, true, 'Approved', actor);
      const rvpRes = await returns.bookReversePickup(retReq.id, actor);
      expect(rvpRes.reverseShipment.paymentMode).toBe('Pickup');
      await expect(
        returns.completeQcAndResolve(retReq.id, { qcResult: ReturnQcResult.PASSED, restoreInventory: true }, actor),
      ).rejects.toThrow(/Physical return receipt at warehouse/);
    } finally {
      global.fetch = origFetch;
    }
  });
});
