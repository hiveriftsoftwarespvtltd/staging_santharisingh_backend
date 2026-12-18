export type CcavenueMode = 'production' | 'test';

export interface CcavenueRequestParams {
  merchant_id: string;
  order_id: string;
  currency: string;
  amount: string;
  redirect_url: string;
  cancel_url: string;
  language: string;
  billing_name: string;
  billing_address: string;
  billing_city: string;
  billing_state: string;
  billing_zip: string;
  billing_country: string;
  billing_tel: string;
  billing_email: string;
  delivery_name?: string;
  delivery_address?: string;
  delivery_city?: string;
  delivery_state?: string;
  delivery_zip?: string;
  delivery_country?: string;
  delivery_tel?: string;
  merchant_param1?: string;
  merchant_param2?: string;
  merchant_param3?: string;
  [key: string]: string | undefined;
}

export interface CcavenueResponseParams {
  order_id?: string;
  tracking_id?: string;
  bank_ref_no?: string;
  order_status?: string;
  failure_message?: string;
  payment_mode?: string;
  card_name?: string;
  status_code?: string;
  status_message?: string;
  currency?: string;
  amount?: string;
  mer_amount?: string;
  merchant_id?: string;
  billing_name?: string;
  billing_email?: string;
  billing_tel?: string;
  merchant_param1?: string;
  merchant_param2?: string;
  merchant_param3?: string;
  trans_date?: string;
  retry?: string;
  response_code?: string;
  [key: string]: string | undefined;
}

export interface CcavenueInitiationResult {
  success: true;
  orderId: string;
  orderNumber: string;
  accessToken: string;
  paymentAttemptId: string;
  paymentUrl: string;
  encRequest: string;
  accessCode: string;
  mode: CcavenueMode;
  amount: number;
  currency: string;
}
