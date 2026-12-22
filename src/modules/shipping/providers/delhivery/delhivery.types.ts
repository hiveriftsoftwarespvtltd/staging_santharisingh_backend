export interface DelhiveryPincodeResponse {
  delivery_codes?: Array<{
    postal_code?: {
      pin?: number | string;
      city?: string;
      state_code?: string;
      pre_paid?: string;
      cod?: string;
      pickup?: string;
      repl?: string;
      cash?: string;
      remarks?: string;
      inc?: string;
      is_oda?: string;
      max_weight?: number;
      max_amount?: number;
      district?: string;
    };
  }>;
}

export interface DelhiveryCmuResponse {
  success?: boolean;
  upload_wbn?: string;
  rmk?: string;
  error?: boolean;
  packages?: Array<{
    waybill?: string;
    refnum?: string;
    status?: string;
    remarks?: string[];
    serviceable?: boolean;
  }>;
}

export interface DelhiveryTrackingResponse {
  ShipmentData?: Array<{
    Shipment?: {
      AWB?: string;
      ReferenceNo?: string;
      PickUpDate?: string;
      DeliveryDate?: string;
      Destination?: string;
      Origin?: string;
      DispatchCount?: number;
      Status?: {
        Status?: string;
        StatusType?: string;
        StatusCode?: string;
        StatusDateTime?: string;
        StatusLocation?: string;
        Instructions?: string;
      };
      Scans?: Array<{
        ScanDetail?: {
          Scan?: string;
          ScanType?: string;
          ScanDateTime?: string;
          ScannedLocation?: string;
          Instructions?: string;
          StatusCode?: string;
        };
      }>;
    };
  }>;
}

export interface DelhiveryKinkoRateItem {
  total_amount?: number;
  gross_amount?: number;
  charged_weight?: number;
  zone?: string;
  tax_data?: Record<string, any>;
}

export interface ConfigurationBlocker {
  key: string;
  label: string;
  severity: 'BLOCKER' | 'WARNING';
  message: string;
}
