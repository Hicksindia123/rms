/** DEC-83: Product Registration API shapes (mirror backend app/modules/product_registration/schemas.py). */

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
}

export interface PackSize {
  product_id: string;
  product_code: string;
  product_name: string;
  category_name: string | null;
  is_active: boolean;
  units_per_carton: number | null;
  updated_at: string | null;
}

export interface PackSizeImportIssue {
  row: number;
  product_code: string | null;
  message: string;
}

export interface PackSizeImportResult {
  dry_run: boolean;
  rows_read: number;
  to_change: number;
  unchanged: number;
  skipped_blank: number;
  errors: PackSizeImportIssue[];
  applied: boolean;
}

export type BatchStatus = 'ACTIVE' | 'VOID';

export interface Batch {
  id: string;
  batch_no: string;
  product_id: string;
  product_code: string;
  product_name: string;
  units_per_carton: number;
  carton_count: number;
  unit_count: number;
  first_carton_serial: string;
  last_carton_serial: string;
  status: BatchStatus;
  remarks: string | null;
  void_reason: string | null;
  voided_at: string | null;
  created_at: string;
  created_by_name: string | null;
  registered_units: number;
  dispatched_cartons: number;
}

export interface Carton {
  id: string;
  carton_no: number;
  serial_no: string;
  token: string;
  url: string;
  status: BatchStatus;
  unit_count: number;
  registered_units: number;
  dispatch_id: string | null;
  dispatch_no: string | null;
  party_name: string | null;
}

export interface LookupResult {
  kind: 'CARTON' | 'UNIT';
  serial_no: string;
  token: string;
  url: string;
  status: string;
  product_code: string;
  product_name: string;
  batch_id: string;
  batch_no: string;
  carton_serial: string;
  unit_count: number | null;
  registered_units: number | null;
  dispatch: {
    dispatch_id: string;
    dispatch_no: string;
    party_name: string;
    doc_type_label: string;
    doc_no: string;
    doc_date: string;
  } | null;
  registration: {
    registration_id: string;
    registration_no: string;
    full_name: string;
    mobile: string;
    state_name: string;
    district_name: string;
    registered_at: string;
  } | null;
}

export interface Party {
  id: string;
  code: string;
  name: string;
  station_name: string | null;
}

export interface DocType {
  code: string;
  label: string;
}

export interface CartonCheckRow {
  input: string;
  ok: boolean;
  carton_id: string | null;
  serial_no: string | null;
  product_code: string | null;
  product_name: string | null;
  unit_count: number | null;
  problem: string | null;
}

export interface DispatchCarton {
  carton_id: string;
  serial_no: string;
  product_code: string;
  product_name: string;
  unit_count: number;
  registered_units: number;
  is_active: boolean;
}

export interface Dispatch {
  id: string;
  dispatch_no: string;
  party_id: string;
  party_code: string;
  party_name: string;
  doc_type_code: string;
  doc_type_label: string;
  doc_no: string;
  doc_date: string;
  remarks: string | null;
  carton_count: number;
  unit_count: number;
  status: 'ACTIVE' | 'CANCELLED';
  cancel_reason: string | null;
  cancelled_at: string | null;
  created_at: string;
  created_by_name: string | null;
  cartons: DispatchCarton[] | null;
}

export interface DispatchCreateIn {
  party_id: string;
  doc_type_code: string;
  doc_no: string;
  doc_date: string;
  remarks?: string | null;
  cartons: string[];
}

export interface Registration {
  id: string;
  registration_no: string;
  created_at: string;
  product_id: string;
  product_code: string;
  product_name: string;
  unit_serial: string;
  carton_serial: string;
  customer_id: string;
  full_name: string;
  mobile: string;
  state_name: string;
  district_name: string;
  party_name: string | null;
  language: string;
}

export interface Customer {
  id: string;
  full_name: string;
  mobile: string;
  state_name: string;
  district_name: string;
  registrations: number;
  first_registered_at: string;
  last_registered_at: string;
}

export type SummaryGroup = 'state' | 'district' | 'product' | 'distributor';

export interface SummaryRow {
  key: string | null;
  label: string;
  sublabel: string | null;
  registrations: number;
  customers: number;
}

export interface Overview {
  registrations: number;
  customers: number;
  units_generated: number;
  units_registered: number;
  cartons_dispatched: number;
  registrations_last_30_days: number;
}

export interface RegistrationFilters {
  q?: string | undefined;
  product_id?: string | undefined;
  state_id?: string | undefined;
  district_id?: string | undefined;
  party_id?: string | undefined;
  date_from?: string | undefined;
  date_to?: string | undefined;
}

// --- public page ---------------------------------------------------------------------------
export interface PublicTexts {
  lang: string;
  languages: Array<{ code: string; name: string }>;
  company_name: string;
  texts: Record<string, string>;
}

export interface PublicState {
  code: string;
  name: string;
}

export interface PublicDistrict {
  id: string;
  name: string;
}

export interface PublicQr {
  kind: 'UNIT' | 'CARTON';
  product_name: string;
  serial_no: string | null;
  registered: boolean;
  registered_on: string | null;
  registered_mobile: string | null;
}

export interface OtpSent {
  otp_id: string;
  expires_in: number;
  resend_in: number;
  /** DEC-84: the OTP itself while the OTP test mode is on (no SMS sent until DLT). */
  test_code?: string | null;
}

export interface OtpVerified {
  session_token: string;
  mobile: string;
  expires_in: number;
}

export interface Registered {
  registration_no: string;
  product_name: string;
  unit_serial: string;
  registered_at: string;
}
