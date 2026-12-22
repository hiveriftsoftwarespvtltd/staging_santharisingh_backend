import { CourierShipmentStatus, CourierShippingMode } from '@prisma/client';

export interface CourierCapabilities {
  provider: 'DELHIVERY';
  environment: 'staging' | 'production';
  enabled: boolean;
  prepaidOnly: boolean;
  domesticOnly: boolean;
  manualBooking: boolean;
  autoBooking: boolean;
  bulkBooking: boolean;
  autoPickup: boolean;
  trackingSync: boolean;
  webhooks: boolean;
  ndr: boolean;
  rto: boolean;
  reversePickup: boolean;
  returnQc: boolean;
}

export interface NormalizedServiceability {
  pincode: string;
  serviceable: boolean;
  prepaidServiceable: boolean;
  reversePickupAvailable: boolean;
  embargo: boolean;
  city: string | null;
  stateCode: string | null;
  estimatedDays: string | null;
  apiUnavailable?: boolean;
  reason?: string;
  fromCache?: boolean;
  checkedAt: Date;
}

export interface NormalizedRateQuote {
  originPincode: string;
  destinationPincode: string;
  weightGrams: number;
  volumetricWeightGrams: number;
  chargeableWeightGrams: number;
  shippingMode: CourierShippingMode;
  paymentMode: 'Prepaid';
  estimatedCost: number;
  chargedWeightGrams?: number;
  zone?: string | null;
  taxBreakdown?: Record<string, any> | null;
  apiAvailable: boolean;
  note: string;
  rawSummary?: any;
}

export interface ForwardBookingInput {
  shipmentReference: string;
  orderNumber: string;
  orderDateIso: string;
  totalAmount: number;
  shippingMode: 'Surface' | 'Express';
  customerName: string;
  customerPhone: string;
  customerAddressLine1: string;
  customerAddressLine2?: string;
  customerCity: string;
  customerState: string;
  customerPincode: string;
  productsDescription: string;
  itemsCount: number;
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  pickupWarehouseName: string;
  returnAddress: string;
  returnCity: string;
  returnState: string;
  returnPincode: string;
  returnPhone: string;
  sellerName?: string;
  sellerAddress?: string;
  sellerGstTin?: string;
}

export interface ReverseBookingInput {
  shipmentReference: string;
  orderNumber: string;
  orderDateIso: string;
  declaredValue: number;
  shippingMode: 'Surface' | 'Express';
  customerName: string;
  customerPhone: string;
  customerAddressLine1: string;
  customerAddressLine2?: string;
  customerCity: string;
  customerState: string;
  customerPincode: string;
  productsDescription: string;
  itemsCount: number;
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  returnWarehouseName: string;
  returnAddress: string;
  returnCity: string;
  returnState: string;
  returnPincode: string;
  returnPhone: string;
}

export interface BookingOutcome {
  success: boolean;
  unknownOutcome?: boolean;
  awbNumber: string | null;
  uploadWbn?: string | null;
  remarks?: string | null;
  rawResponse?: any;
}

export interface NormalizedScanEvent {
  rawStatus: string;
  rawStatusCode: string | null;
  mappedStatus: CourierShipmentStatus;
  location: string | null;
  instructions: string | null;
  eventTime: Date;
  isKnown: boolean;
  isNdr: boolean;
  isRto: boolean;
  rawPayload?: any;
}

export interface NormalizedTrackingPayload {
  awbNumber: string;
  referenceNo: string | null;
  currentStatus: CourierShipmentStatus;
  rawStatus: string | null;
  rawStatusCode: string | null;
  lastLocation: string | null;
  instructions: string | null;
  pickupDate: Date | null;
  deliveredDate: Date | null;
  dispatchCount: number;
  isNdr: boolean;
  isRto: boolean;
  events: NormalizedScanEvent[];
  rawPayload?: any;
}

export interface CourierLabelResult {
  awbNumber: string;
  pdfUrl?: string | null;
  pdfBuffer?: Buffer | null;
  labelJson?: any;
}

export interface CourierPickupInput {
  pickupLocation: string;
  pickupDate: string;
  pickupTime: string;
  expectedPackageCount: number;
}

export interface CourierPickupOutcome {
  success: boolean;
  providerPickupId: string | null;
  message?: string;
  rawResponse?: any;
}

export interface CourierWarehouseInput {
  name: string;
  registeredName?: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
  phone: string;
  email: string;
  returnAddress?: string;
  returnCity?: string;
  returnState?: string;
  returnPincode?: string;
  returnCountry?: string;
}

export interface CourierProviderPort {
  getCapabilities(): CourierCapabilities;
  checkPincodeServiceability(pincode: string): Promise<NormalizedServiceability>;
  estimateRates(params: {
    originPincode: string;
    destinationPincode: string;
    weightGrams: number;
    shippingMode: 'Surface' | 'Express';
    shipmentStatusType?: 'Delivered' | 'RTO' | 'DTO';
  }): Promise<NormalizedRateQuote>;
  bookForwardShipment(input: ForwardBookingInput): Promise<BookingOutcome>;
  bookReverseShipment(input: ReverseBookingInput): Promise<BookingOutcome>;
  reconcileByReference(referenceNo: string): Promise<NormalizedTrackingPayload | null>;
  fetchTracking(awbs: string[]): Promise<NormalizedTrackingPayload[]>;
  fetchLabel(awb: string): Promise<CourierLabelResult>;
  editShipment(input: {
    waybill: string;
    name?: string;
    add?: string;
    phone?: string;
    gm?: number;
    shipment_length?: number;
    shipment_width?: number;
    shipment_height?: number;
    product_details?: string;
  }): Promise<{ success: boolean; message?: string; rawResponse?: any }>;
  cancelShipment(waybill: string): Promise<{ success: boolean; message?: string; rawResponse?: any }>;
  requestPickup(input: CourierPickupInput): Promise<CourierPickupOutcome>;
  submitNdrAction(input: {
    waybill: string;
    act: 'RE-ATTEMPT' | 'DEFER_DLV' | 'EDIT_DETAILS';
    deferred_date?: string;
    name?: string;
    phone?: string;
    add?: string;
  }): Promise<{ success: boolean; uplId: string | null; rawResponse?: any }>;
  createWarehouse(input: CourierWarehouseInput): Promise<{ success: boolean; rawResponse?: any }>;
  editWarehouse(input: CourierWarehouseInput): Promise<{ success: boolean; rawResponse?: any }>;
}
