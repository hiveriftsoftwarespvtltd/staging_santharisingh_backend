import { CourierShippingMode, ReturnQcResult, ReturnResolutionType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class EstimateRatesDto {
  @IsOptional() @IsString() originPincode?: string;
  @IsString() destinationPincode!: string;
  @IsNumber() @Min(1) actualWeightGrams!: number;
  @IsOptional() @IsNumber() @Min(0.1) lengthCm?: number;
  @IsOptional() @IsNumber() @Min(0.1) widthCm?: number;
  @IsOptional() @IsNumber() @Min(0.1) heightCm?: number;
  @IsOptional() @IsEnum(CourierShippingMode) shippingMode?: CourierShippingMode;
  @IsOptional() @IsString() shipmentStatusType?: 'Delivered' | 'RTO' | 'DTO';
}

export class AllocationItemDto {
  @IsOptional() @IsString() orderItemId?: string;
  @IsOptional() @IsString() variantId?: string;
  @IsInt() @Min(1) quantity!: number;
}

export class BookShipmentDto {
  @IsString() orderId!: string;
  @IsOptional() @IsString() warehouseId?: string;
  @IsOptional() @IsEnum(CourierShippingMode) shippingMode?: CourierShippingMode;
  @IsOptional() @IsNumber() @Min(1) weightGrams?: number;
  @IsOptional() @IsNumber() @Min(0.1) lengthCm?: number;
  @IsOptional() @IsNumber() @Min(0.1) widthCm?: number;
  @IsOptional() @IsNumber() @Min(0.1) heightCm?: number;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AllocationItemDto)
  items?: AllocationItemDto[];
  @IsOptional() @IsBoolean() confirmPackingCompleted?: boolean;
  @IsOptional() @IsString() notes?: string;
}

export class BulkBookShipmentsDto {
  @IsArray() @IsString({ each: true }) orderIds!: string[];
  @IsOptional() @IsString() warehouseId?: string;
  @IsOptional() @IsEnum(CourierShippingMode) shippingMode?: CourierShippingMode;
  @IsOptional() @IsBoolean() confirmPackingCompleted?: boolean;
}

export class EditShipmentDto {
  @IsOptional() @IsString() customerName?: string;
  @IsOptional() @IsString() addressLine1?: string;
  @IsOptional() @IsString() customerPhone?: string;
  @IsOptional() @IsNumber() @Min(1) weightGrams?: number;
  @IsOptional() @IsNumber() @Min(0.1) lengthCm?: number;
  @IsOptional() @IsNumber() @Min(0.1) widthCm?: number;
  @IsOptional() @IsNumber() @Min(0.1) heightCm?: number;
  @IsOptional() @IsString() productDetails?: string;
}

export class CancelShipmentDto {
  @IsOptional() @IsString() reason?: string;
}

export class BulkLabelsDto {
  @IsArray() @IsString({ each: true }) shipmentIds!: string[];
}

export class CreateWarehouseDto {
  @IsString() displayName!: string;
  @IsString() warehouseCode!: string;
  @IsOptional() @IsString() registeredName?: string;
  @IsString() address!: string;
  @IsOptional() @IsString() landmark?: string;
  @IsString() city!: string;
  @IsString() state!: string;
  @IsString() pincode!: string;
  @IsOptional() @IsString() contactName?: string;
  @IsOptional() @IsString() contactPhone?: string;
  @IsOptional() @IsString() contactEmail?: string;
  @IsOptional() @IsString() returnAddress?: string;
  @IsOptional() @IsString() returnCity?: string;
  @IsOptional() @IsString() returnState?: string;
  @IsOptional() @IsString() returnPincode?: string;
  @IsOptional() @IsString() returnPhone?: string;
  @IsOptional() @IsBoolean() syncWithProvider?: boolean;
  @IsOptional() @IsBoolean() isDefaultPickup?: boolean;
  @IsOptional() @IsBoolean() isDefaultReturn?: boolean;
  @IsOptional() @IsBoolean() isVerifiedWithProvider?: boolean;
  @IsOptional() @IsString() verificationNote?: string;
}

export class UpdateWarehouseDto {
  @IsOptional() @IsString() displayName?: string;
  @IsOptional() @IsString() registeredName?: string;
  @IsOptional() @IsString() address?: string;
  @IsOptional() @IsString() landmark?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsString() pincode?: string;
  @IsOptional() @IsString() contactName?: string;
  @IsOptional() @IsString() contactPhone?: string;
  @IsOptional() @IsString() contactEmail?: string;
  @IsOptional() @IsString() returnAddress?: string;
  @IsOptional() @IsString() returnCity?: string;
  @IsOptional() @IsString() returnState?: string;
  @IsOptional() @IsString() returnPincode?: string;
  @IsOptional() @IsString() returnPhone?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() isVerifiedWithProvider?: boolean;
  @IsOptional() @IsString() verificationNote?: string;
  @IsOptional() @IsBoolean() syncWithProvider?: boolean;
  @IsOptional() @IsBoolean() isDefaultPickup?: boolean;
  @IsOptional() @IsBoolean() isDefaultReturn?: boolean;
}

export class CreatePickupDto {
  @IsString() warehouseId!: string;
  @IsString() pickupDate!: string;
  @IsString() pickupTime!: string;
  @IsOptional() @IsArray() @IsString({ each: true }) shipmentIds?: string[];
}

export class NdrActionDto {
  @IsString()
  actionType!: 'RE-ATTEMPT' | 'DEFER_DLV' | 'EDIT_DETAILS' | 'REQUEST_RTO' | 'REMARK_ONLY';
  @IsOptional() @IsString() deferredDate?: string;
  @IsOptional() @IsString() customerName?: string;
  @IsOptional() @IsString() customerPhone?: string;
  @IsOptional() @IsString() addressLine1?: string;
  @IsOptional() @IsBoolean() customerConfirmed?: boolean;
  @IsOptional() @IsString() customerNote?: string;
  @IsOptional() @IsString() adminRemarks?: string;
}

export class ReceiveRtoDto {
  @IsString() packageCondition!: string;
  @IsBoolean() qcPassed!: boolean;
  @IsOptional() @IsString() qcNotes?: string;
  @IsOptional() @IsInt() @Min(0) restockQty?: number;
  @IsOptional() @IsInt() @Min(0) damagedQty?: number;
  @IsOptional() @IsInt() @Min(0) missingQty?: number;
  @IsOptional() @IsNumber() @Min(0) rtoShippingCost?: number;
  @IsOptional() @IsBoolean() restoreInventory?: boolean;
  @IsOptional() @IsBoolean() initiateRefund?: boolean;
}

export class ReturnRequestedItemDto {
  @IsString() orderItemId!: string;
  @IsInt() @Min(1) quantity!: number;
}

export class CreateReturnDto {
  @IsEnum(ReturnResolutionType) resolutionType!: ReturnResolutionType;
  @IsString() reason!: string;
  @IsOptional() @IsString() customerComment?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) evidenceImages?: string[];
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReturnRequestedItemDto)
  requestedItems?: ReturnRequestedItemDto[];
}

export class ReturnDecisionDto {
  @IsOptional() @IsString() note?: string;
}

export class ReturnQcDto {
  @IsEnum(ReturnQcResult) qcResult!: ReturnQcResult;
  @IsOptional() @IsString() qcNotes?: string;
  @IsOptional() @IsBoolean() restoreInventory?: boolean;
  @IsOptional() @IsBoolean() issueRefund?: boolean;
  @IsOptional() @IsBoolean() createExchangeShipment?: boolean;
}

export class UpdateShippingSettingsDto {
  @IsOptional() @IsBoolean() delhiveryEnabled?: boolean;
  @IsOptional() @IsBoolean() manualBookingEnabled?: boolean;
  @IsOptional() @IsBoolean() autoBookingEnabled?: boolean;
  @IsOptional() @IsBoolean() bulkBookingEnabled?: boolean;
  @IsOptional() @IsBoolean() requirePaymentVerified?: boolean;
  @IsOptional() @IsBoolean() requirePackingCompleted?: boolean;
  @IsOptional() @IsBoolean() autoPickupEnabled?: boolean;
  @IsOptional() @IsBoolean() trackingSyncEnabled?: boolean;
  @IsOptional() @IsInt() @Min(5) @Max(1440) trackingSyncIntervalMins?: number;
  @IsOptional() @IsBoolean() customerNotifications?: boolean;
  @IsOptional() @IsBoolean() ndrManagementEnabled?: boolean;
  @IsOptional() @IsBoolean() reversePickupEnabled?: boolean;
  @IsOptional() @IsBoolean() returnQcEnabled?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(60) returnWindowDays?: number;
  @IsOptional() @IsBoolean() exchangeAllowed?: boolean;
  @IsOptional() @IsString() refundPolicyNote?: string;
  @IsOptional() @IsEnum(CourierShippingMode) defaultShippingMode?: CourierShippingMode;
  @IsOptional() @IsInt() @Min(1000) volumetricDivisor?: number;
  @IsOptional() @IsInt() @Min(1) defaultPackageWeightGrams?: number;
  @IsOptional() @IsNumber() @Min(0.1) defaultLengthCm?: number;
  @IsOptional() @IsNumber() @Min(0.1) defaultWidthCm?: number;
  @IsOptional() @IsNumber() @Min(0.1) defaultHeightCm?: number;
  @IsOptional() @IsNumber() @Min(0) flatShippingFee?: number;
  @IsOptional() @IsNumber() @Min(0) freeShippingThreshold?: number;
  @IsOptional() @IsNumber() @Min(0) weightBasedRatePer500g?: number;
  @IsOptional() @IsString() defaultPickupWarehouseId?: string;
  @IsOptional() @IsString() defaultReturnWarehouseId?: string;
}
