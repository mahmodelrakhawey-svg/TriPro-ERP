import { Account, JournalLinePartyType } from '../types';
import { isSupplierControlAccount, normalizeArabicName } from './supplierMatching';

export interface AccountPartyRule {
  partyType: JournalLinePartyType;
  required: boolean;
  label: string;
  hint?: string;
}

/**
 * Determines whether a GL account belongs to a subledger party dimension
 * (supplier, customer, employee, or fixed asset) and whether selecting a party is mandatory.
 */
export function detectAccountPartyRule(
  account: Pick<Account, 'id' | 'code' | 'name'> | null | undefined,
  getSystemAccount?: (key: string) => Account | undefined
): AccountPartyRule | null {
  if (!account) return null;

  const code = (account.code || '').trim();
  const normName = normalizeArabicName(account.name);
  const accId = account.id;

  // 1. Suppliers (الموردين)
  const suppAcc = getSystemAccount?.('SUPPLIERS');
  if ((suppAcc && suppAcc.id === accId) || isSupplierControlAccount({ code, name: account.name })) {
    return {
      partyType: 'supplier',
      required: true,
      label: 'المورد (الأستاذ المساعد)',
    };
  }

  // 2. Customers (العملاء)
  const custAcc = getSystemAccount?.('CUSTOMERS');
  const isCustomerAccount =
    (custAcc && custAcc.id === accId) ||
    code === '1221' ||
    code.startsWith('1221') ||
    code === '1241' ||
    ((normName.includes('العملاء') || normName.includes('عملاء')) &&
      !normName.includes('اوراق') &&
      !code.startsWith('1222') &&
      code !== '122');

  if (isCustomerAccount) {
    return {
      partyType: 'customer',
      required: true,
      label: 'العميل (الأستاذ المساعد)',
    };
  }

  // 3. Employees (الموظفون: السلف / العهد / مستحقات الرواتب)
  const advAcc = getSystemAccount?.('EMPLOYEE_ADVANCES');
  const accruedSalAcc = getSystemAccount?.('ACCRUED_SALARIES');
  const isEmployeeAdvanceOrCustody =
    (advAcc && advAcc.id === accId) ||
    code === '1223' ||
    code.startsWith('1223') ||
    normName.includes('سلف موظف') ||
    normName.includes('سلف العاملين') ||
    normName.includes('عهد موظف') ||
    normName.includes('عهد العاملين') ||
    normName.includes('ذمم موظف');

  if (isEmployeeAdvanceOrCustody) {
    return {
      partyType: 'employee',
      required: true,
      label: 'الموظف (السلف / العهد)',
    };
  }

  const isAccruedSalary =
    (accruedSalAcc && accruedSalAcc.id === accId) ||
    code === '2251' ||
    code.startsWith('2251') ||
    normName.includes('رواتب مستحقه') ||
    normName.includes('رواتب واجور مستحقه') ||
    normName.includes('مستحقات موظف');

  if (isAccruedSalary) {
    return {
      partyType: 'employee',
      required: false,
      label: 'الموظف (اختياري للاستحقاق الجماعي)',
      hint: 'اختر الموظف عند تسوية مستحقات موظف محدد ليظهر في كشف حسابه.',
    };
  }

  // 4. Fixed Assets (الأصول الثابتة - اختياري مع تنبيه)
  const fixedAssetAcc = getSystemAccount?.('ASSETS_FIXED');
  const accumDeprAcc = getSystemAccount?.('ACCUMULATED_DEPRECIATION');
  const isFixedAsset =
    (fixedAssetAcc && fixedAssetAcc.id === accId) ||
    (accumDeprAcc && accumDeprAcc.id === accId) ||
    ((code.startsWith('111') || code === '11') && !code.startsWith('12')) ||
    normName.includes('اصول ثابته') ||
    normName.includes('اصل ثابت') ||
    normName.includes('مجمع اهلاك');

  if (isFixedAsset) {
    return {
      partyType: 'asset',
      required: false,
      label: 'الأصل الثابت (للتسويات الرأسمالية)',
      hint: 'تنبيه: يُفضّل إضافة الأصول وإهلاكها من شاشة «إدارة الأصول الثابتة»؛ استخدم هذا الربط للتسويات المحاسبية فقط.',
    };
  }

  return null;
}

export function getPartyTypeBadgeLabel(partyType?: JournalLinePartyType | string | null): string {
  switch (partyType) {
    case 'supplier':
      return 'مورد';
    case 'customer':
      return 'عميل';
    case 'employee':
      return 'موظف';
    case 'asset':
      return 'أصل ثابت';
    default:
      return '';
  }
}
