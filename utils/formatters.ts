/**
 * دوال مساعدة لتنسيق الأرقام والنسب المئوية بشكل آمن
 * تتجنب أخطاء .toLocaleString() على القيم الفارغة (null/undefined)
 */

export const formatNumber = (value: number | null | undefined, options?: Intl.NumberFormatOptions) => {
  const numericValue = value ?? 0; // استخدام Nullish coalescing لتعيين 0 كقيمة افتراضية
  return numericValue.toLocaleString('en-US', options);
};

export const formatPercentage = (value: number | null | undefined, options?: Intl.NumberFormatOptions) => {
  const numericValue = value ?? 0;
  return `${numericValue.toLocaleString('en-US', options)}%`;
};

export const formatOptionalNumber = (value: number | null | undefined, options?: Intl.NumberFormatOptions) => {
  if (value === null || value === undefined || value === 0) return '-';
  return value.toLocaleString('en-US', options);
};

/**
 * يُرجع تاريخ اليوم المحلي بصيغة YYYY-MM-DD لتجنب ترحيل التاريخ لليوم التالي بعد 10 مساءً بسبب UTC.
 */
export const getLocalDateString = (d: Date = new Date()): string => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * يبني صيغ الاسم العربي المحتملة (تطبيع ى/ي، أ/إ/آ/ا، ة/ه) لضمان مطابقة الأسماء في البحث وكشوف الحساب.
 */
export const buildArabicSearchVariants = (text: string): string[] => {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (!trimmed) return [];
  const normA = trimmed.replace(/ى/g, 'ي').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه');
  const normB = trimmed.replace(/ي/g, 'ى').replace(/ه/g, 'ة');
  const normC = trimmed.replace(/ي/g, 'ى').replace(/ة/g, 'ه');
  const normD = normA.replace(/ي/g, 'ى');
  const normHamza = normA.replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  const normHamzaAlt = trimmed.replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  return Array.from(new Set([text.trim(), trimmed, normA, normB, normC, normD, normHamza, normHamzaAlt])).filter(Boolean);
};