export interface ShiftDrawerTransaction {
  id: string;
  transaction_type: string;
  amount: number;
  payment_method?: string;
  reason?: string;
  custodian_or_payer_name?: string;
  customer_phone?: string;
  delivery_date?: string;
  booking_notes?: string;
  created_at: string;
}

export interface ShiftRecord {
  id: string;
  organization_id: string;
  user_id: string;
  pos_terminal_id?: string;
  start_time: string;
  end_time?: string;
  status: 'OPEN' | 'CLOSED';
  opening_balance: number;
  actual_cash?: number;
  expected_cash?: number;
  difference?: number;
  total_gross_sales?: number;
  total_cash_sales?: number;
  total_card_sales?: number;
  total_instapay_sales?: number;
  total_wallet_sales?: number;
  total_redeemed_deposits?: number;
  total_credit_sales?: number;
  total_paid_ins?: number;
  total_paid_outs?: number;
  total_safe_drops?: number;
  total_custodian_advances?: number;
  total_cash_returns?: number;
  total_cash_deposits_in?: number;
  total_wallet_deposits_in?: number;
  total_instapay_deposits_in?: number;
  total_card_deposits_in?: number;
  total_deposits_in?: number;
  total_cash_deposits_refund?: number;
  total_wallet_deposits_refund?: number;
  total_instapay_deposits_refund?: number;
  total_deposits_refund?: number;
  cash_deposits_in?: number;
  wallet_deposits_in?: number;
  instapay_deposits_in?: number;
  card_deposits_in?: number;
  cash_deposits_refund?: number;
  wallet_deposits_refund?: number;
  instapay_deposits_refund?: number;
  notes?: string;
  closing_journal_entry_id?: string;
  created_at: string;
  // Joined fields
  cashier_name?: string;
  org_name?: string;
  terminal_name?: string;
}

export interface ShiftOrderItem {
  productId: string;
  productName: string;
  sku: string;
  categoryName: string;
  unitLabel: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  notes?: string;
}

export interface ShiftSoldItemSummary {
  productId: string;
  productName: string;
  sku: string;
  categoryName: string;
  unitLabel: string;
  quantity: number;
  totalAmount: number;
}

export interface OrderRecord {
  id: string;
  order_number: string;
  created_at: string;
  grand_total: number;
  payment_method: string;
  status: string;
  total_tax?: number;
  total_discount?: number;
  delivery_fee?: number;
  discount_percent?: number;
  discount_approved_by?: string | null;
  customer_name?: string;
  items?: ShiftOrderItem[];
}

export function getShiftPeriodType(startTimeStr: string): 'MORNING' | 'EVENING' {
  try {
    const date = new Date(startTimeStr);
    const hour = date.getHours();
    return hour >= 5 && hour < 16 ? 'MORNING' : 'EVENING';
  } catch {
    return 'MORNING';
  }
}
