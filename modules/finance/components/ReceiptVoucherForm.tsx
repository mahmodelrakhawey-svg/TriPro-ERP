import { logger } from '../../../utils/logger';
import { uploadVoucherAttachments } from '../../../services/voucherAttachmentService';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { supabase } from '../../../supabaseClient';
import { useAccounting } from '../../../context/AccountingContext';
import { useAuth } from '../../../context/AuthContext';
import { ArrowDownLeft, Save, Loader2, User, Wallet, Calendar, FileText, Building2, ArrowRight, ArrowLeft, Plus, Search, Upload, Paperclip, X, CircleDollarSign, Download, Eye, Layers, Printer, MessageCircle, Edit } from 'lucide-react';
import { ReceiptVoucherPrint } from '../reports/ReceiptVoucherPrint';
import { useToast } from '../../../context/ToastContext';
import { VoucherSchema } from '../../../utils/schemas';
import { useNavigate, useLocation } from 'react-router-dom';
import { ApprovalWorkflowService } from '../../../services/approvalWorkflowService';
import { getActiveOrgIdSync, resolveActiveOrgId, ensureDocumentJournalOrgSync } from '../../../services/tenantContext';
import { getLocalDateString } from '../../../utils/formatters';

const ReceiptVoucherForm = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const DEMO_EMAIL = 'demo@tripro.com';
  const DEMO_USER_ID = 'demo-user-id';
  const { addEntry, vouchers, updateVoucher, costCenters, getSystemAccount, customers, accounts, can, addDemoReceiptVoucher, isDemo, organization, currentSelectedOrgId, refreshData } = useAccounting();
  const { currentUser } = useAuth();
  const isSubmittingRef = useRef(false);
  
  const [formData, setFormData] = useState({
    customerId: '',
    treasuryId: '',
    amount: 0,
    date: getLocalDateString(),
    notes: '',
    voucherNumber: '',
    paymentMethod: 'cash',
    currency: 'EGP',
    exchangeRate: 1,
    costCenterId: ''
  });
  const [loading, setLoading] = useState(false);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [isEditing, setIsEditing] = useState(false);
  const [currentVoucherId, setCurrentVoucherId] = useState<string | null>(null);
  const [existingAttachments, setExistingAttachments] = useState<any[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { showToast } = useToast();
  // إضافة حالة للرصيد اللحظي المباشر للعميل
  const [dynamicBalance, setDynamicBalance] = useState<number | null>(null);
  const [customerSearchTerm, setCustomerSearchTerm] = useState('');

  // استخراج معلمات الرابط إن وجدت
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const preCustomerId = params.get('customerId');
    const preAmount = params.get('amount');
    const preNotes = params.get('notes');
    if (preCustomerId) {
      setFormData(prev => ({
        ...prev,
        customerId: preCustomerId,
        amount: preAmount ? parseFloat(preAmount) || prev.amount : prev.amount,
        notes: preNotes ? decodeURIComponent(preNotes) : prev.notes
      }));
    }
  }, [location.search]);

  // تصفية العملاء بناءً على نص البحث
  const filteredCustomers = useMemo(() => {
    return customers.filter(c => 
      (c.name || '').toLowerCase().includes(customerSearchTerm.toLowerCase())
    );
  }, [customers, customerSearchTerm]);

  // جلب الرصيد الحقيقي (فواتير + مستخلصات - تحصيلات) فور اختيار العميل
  useEffect(() => {
    const getRealBalance = async () => {
      if (!formData.customerId) { setDynamicBalance(null); return; }
      
      const customer: Record<string, any> | undefined = customers.find(c => c.id === formData.customerId);
      if (!customer) return;

      const userOrgId = organization?.id;
      if (!userOrgId) {
          setDynamicBalance(null);
          return;
      }

      const customerAcc = getSystemAccount('CUSTOMERS');
      if (!customerAcc) {
          logger.error("Customer A/R account not found for balance calculation.");
          setDynamicBalance(null);
          return;
      }

      // 🛡️ الحل الشامل: جمع معرفات القيود من المستندات المرتبطة بالعميل ومستخلصات المقاولات
      const [
          invRes, recRes, retRes, cnRes, chqRes, ordRes,
          clientProjectsRes,
          manualEntriesRes
      ] = await Promise.all([
          supabase.from('invoices').select('related_journal_entry_id').eq('customer_id', customer.id).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null),
          supabase.from('receipt_vouchers').select('related_journal_entry_id').eq('customer_id', customer.id).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null),
          supabase.from('sales_returns').select('related_journal_entry_id').eq('customer_id', customer.id).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null),
          supabase.from('credit_notes').select('related_journal_entry_id').eq('customer_id', customer.id).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null),
          supabase.from('cheques').select('related_journal_entry_id').eq('party_id', customer.id).eq('type', 'incoming').eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null),
          supabase.from('orders').select('related_journal_entry_id').eq('customer_id', customer.id).eq('organization_id', userOrgId).not('related_journal_entry_id', 'is', null),
          supabase.from('projects').select('id, name').eq('customer_id', customer.id).eq('organization_id', userOrgId),
          supabase.from('journal_entries').select('id, related_document_type, reference, description').eq('organization_id', userOrgId).eq('status', 'posted').ilike('description', `%${customer.name}%`)
      ]);

      const allEntryIds = new Set<string>();
      invRes.data?.forEach(i => i.related_journal_entry_id && allEntryIds.add(i.related_journal_entry_id));
      recRes.data?.forEach(r => r.related_journal_entry_id && allEntryIds.add(r.related_journal_entry_id));
      retRes.data?.forEach(r => r.related_journal_entry_id && allEntryIds.add(r.related_journal_entry_id));
      cnRes.data?.forEach(c => c.related_journal_entry_id && allEntryIds.add(c.related_journal_entry_id));
      chqRes.data?.forEach(c => c.related_journal_entry_id && allEntryIds.add(c.related_journal_entry_id));
      ordRes.data?.forEach(o => o.related_journal_entry_id && allEntryIds.add(o.related_journal_entry_id));
      manualEntriesRes.data?.forEach(je => allEntryIds.add(je.id));

      // جلب مستخلصات مشاريع هذا العميل
      const projectIds = clientProjectsRes.data?.map(p => p.id) || [];
      if (projectIds.length > 0) {
        const { data: billings } = await supabase.from('project_progress_billings')
          .select('related_journal_entry_id')
          .in('project_id', projectIds)
          .eq('organization_id', userOrgId)
          .not('related_journal_entry_id', 'is', null);
        billings?.forEach(b => b.related_journal_entry_id && allEntryIds.add(b.related_journal_entry_id));
      }

      let movement = 0;
      if (allEntryIds.size > 0) {
          const { data: ledgerLines } = await supabase.from('journal_lines')
            .select('debit, credit')
            .in('journal_entry_id', Array.from(allEntryIds))
            .eq('account_id', customerAcc.id);

          movement = ledgerLines?.reduce((sum, l) => sum + (Number(l.debit) - Number(l.credit)), 0) || 0;
      }
      
      // إذا كان هناك مبيعات مطعم لم تُرحل بعد كقيود يومية (وردية مفتوحة) نأخذها في الحسبان
      const { data: openOrders } = await supabase.from('orders')
        .select('grand_total')
        .eq('customer_id', customer.id)
        .eq('organization_id', userOrgId)
        .is('related_journal_entry_id', null)
        .neq('status', 'CANCELLED');

      const unpostedRestaurantSales = openOrders?.reduce((sum, o) => sum + Number(o.grand_total), 0) || 0;

      const hasOpeningEntry = manualEntriesRes.data?.some((je: Record<string, any>) => 
        je.related_document_type === 'opening_balance' || 
        (je.reference && (je.reference.startsWith('OP-CUST-') || je.reference.startsWith('OP-') || je.reference.startsWith('OB-') || je.reference.startsWith('OPENING-'))) || 
        (je.description && je.description.includes('رصيد افتتاحي'))
      );
      const initialBal = hasOpeningEntry ? 0 : Number(customer.opening_balance || 0);

      setDynamicBalance(initialBal + movement + unpostedRestaurantSales);
    };
    getRealBalance();
  }, [formData.customerId, customers, getSystemAccount, organization?.id]); // Added getSystemAccount to dependencies
  // Print State
  const [voucherToPrint, setVoucherToPrint] = useState<any>(null);
  const [companySettings, setCompanySettings] = useState<any>(null);

  useEffect(() => {
    supabase.rpc('get_current_company_settings').maybeSingle().then(({ data, error }) => {
      if (error) {
        logger.error("فشل جلب إعدادات الشركة عبر RPC:", error);
      } else {
        setCompanySettings(data);
      }
    });
  }, []);

  useEffect(() => {
    if (voucherToPrint) {
      setTimeout(() => {
        window.print();
        setVoucherToPrint(null);
      }, 500);
    }
  }, [voucherToPrint]);

  const receiptVouchers = vouchers.filter(v => v.type === 'receipt');

  // تصفية حسابات الخزينة والبنوك من السياق مباشرة لضمان التحديث الفوري (استبعاد الحسابات الرئيسية والتجميعية قطيعاً)
  const treasuryAccounts = useMemo(() => {
    return accounts.filter(a => 
      !(a.isGroup || a.is_group) &&
      a.code !== '123' && a.code !== '12' && a.code !== '1' && (
        a.name.includes('صندوق') || 
        a.name.includes('خزينة') || 
        a.name.includes('بنك') || 
        a.name.includes('نقد') ||
        a.name.includes('Cash') ||
        a.name.includes('Bank') ||
        a.code.startsWith('123') || a.code.startsWith('101')
      )
    );
  }, [accounts]);

  // تحميل بيانات السند عند التوجيه من السجل
  useEffect(() => {
    if (location.state && location.state.voucherToEdit) {
      loadVoucher(location.state.voucherToEdit);
    }
  }, [location]);

  const loadVoucher = async (voucher: Record<string, any>) => {
    if (!voucher) return;
    setIsEditing(true);
    setCurrentVoucherId(voucher.id);
    
    // نحتاج لجلب تفاصيل إضافية مثل الخزينة المستخدمة من الجدول مباشرة لأن الـ vouchers state قد لا يحتوي على كل شيء
    const { data } = await supabase.from('receipt_vouchers').select('*').eq('id', voucher.id).single();
    
    if (data) {
      setFormData({
        customerId: data.customer_id || '',
        treasuryId: data.treasury_account_id || '',
        amount: data.amount || 0,
        date: data.receipt_date || getLocalDateString(),
        notes: data.notes || '',
      voucherNumber: data.voucher_number || '',
      paymentMethod: data.payment_method || 'cash',
      currency: data.currency || 'EGP',
      exchangeRate: data.exchange_rate || 1,
      costCenterId: data.cost_center_id || ''
      });

      // جلب المرفقات المحفوظة
      const { data: atts } = await supabase.from('receipt_voucher_attachments').select('*').eq('voucher_id', voucher.id);
      setExistingAttachments(atts || []);
    }
    setCustomerSearchTerm('');
  };

  const handleNew = () => {
    setIsEditing(false);
    setCurrentVoucherId(null);
    setFormData({
      customerId: '',
      treasuryId: '',
      amount: 0,
      date: getLocalDateString(),
      notes: '',
      voucherNumber: '',
      paymentMethod: 'cash',
      currency: 'EGP',
      exchangeRate: 1,
      costCenterId: ''
    });
    setAttachments([]);
    setExistingAttachments([]);
    setErrors({});
    setCustomerSearchTerm('');
  };

  const handlePrevious = () => {
    if (receiptVouchers.length === 0) return;
    if (!currentVoucherId) {
      loadVoucher(receiptVouchers[0]);
      return;
    }
    const idx = receiptVouchers.findIndex(v => v.id === currentVoucherId);
    if (idx < receiptVouchers.length - 1) {
      loadVoucher(receiptVouchers[idx + 1]);
    }
  };

  const handleNext = () => {
    if (receiptVouchers.length === 0) return;
    if (!currentVoucherId) {
      loadVoucher(receiptVouchers[0]);
      return;
    }
    const idx = receiptVouchers.findIndex(v => v.id === currentVoucherId);
    if (idx > 0) {
      loadVoucher(receiptVouchers[idx - 1]);
    }
  };

  const downloadAttachment = async (path: string, fileName: string) => {
    try {
      const { data, error } = await supabase.storage.from('documents').download(path);
      if (error) throw error;
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      logger.error('Error downloading:', err);
      showToast('فشل تحميل الملف', 'error');
    }
  };

  const previewAttachment = (path: string) => {
    const { data } = supabase.storage.from('documents').getPublicUrl(path);
    if (data.publicUrl) {
        window.open(data.publicUrl, '_blank');
    }
  };

  const handlePrint = () => {
    const customerName = customers.find(c => c.id === formData.customerId)?.name;
    const printData = {
        ...formData,
        voucher_number: formData.voucherNumber,
        receipt_date: formData.date,
        customers: { name: customerName },
        payment_method: formData.paymentMethod
    };
    setVoucherToPrint(printData);
  };

  const handleWhatsApp = () => {
    const customer = customers.find(c => c.id === formData.customerId);
    if (!customer || !customer.phone) {
      showToast('رقم هاتف العميل غير متوفر في البيانات الأساسية', 'warning');
      return;
    }
    
    const message = `*سند قبض جديد*\n\nمرحباً ${customer.name}،\nتم استلام مبلغ: *${Number(formData.amount).toLocaleString()} ${formData.currency}*\nرقم السند: ${formData.voucherNumber}\nالتاريخ: ${formData.date}\n${formData.notes ? 'البيان: ' + formData.notes : ''}\n\nشكراً لتعاملكم معنا.`;
    
    // تنظيف رقم الهاتف من الرموز غير الرقمية
    const phone = customer.phone.replace(/[^0-9]/g, '');
    const url = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
    window.open(url, '_blank');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || loading) return;
    setErrors({});

    // إعداد البيانات للتحقق
    const validationData = {
      amount: Number(formData.amount),
      date: formData.date,
      treasuryAccountId: formData.treasuryId,
      description: formData.notes,
      partyId: formData.customerId,
      paymentMethod: formData.paymentMethod,
    };

    const result = VoucherSchema.safeParse(validationData);

    if (!result.success) {
        const formattedErrors: Record<string, string> = {};
        result.error.issues.forEach(issue => { formattedErrors[String(issue.path[0])] = issue.message; });
        setErrors(formattedErrors);
        showToast('يرجى تصحيح الأخطاء في النموذج', 'error');
        return;
    }
    setLoading(true);
    isSubmittingRef.current = true;

    // demo simulation: bypass database and update context
    if (!isEditing && (currentUser?.role === 'demo' || isDemo)) {
        const voucherNumber = formData.voucherNumber || `RV-DEMO-${Math.floor(Math.random()*10000)}`;
        const demoVoucher = {
            id: `demo-rv-${Date.now()}`,
            voucherNumber,
            date: formData.date,
            customerId: formData.customerId,
            partyName: customers.find(c => c.id === formData.customerId)?.name,
            amount: formData.amount,
            treasuryId: formData.treasuryId,
            notes: formData.notes,
            paymentMethod: formData.paymentMethod,
            currency: formData.currency,
            exchangeRate: formData.exchangeRate,
            costCenterId: formData.costCenterId
        };
        addDemoReceiptVoucher(demoVoucher);
        showToast('تم حفظ سند القبض (ديمو) بنجاح ✅', 'success');
        handleNew();
        setLoading(false);
        return;
    }

    try {
        const customer = customers.find(c => c.id === formData.customerId);
        const treasury = treasuryAccounts.find(t => t.id === formData.treasuryId);
        const voucherNumber = formData.voucherNumber || `RV-${Date.now().toString().slice(-6)}`;

        const isAdmin = currentUser?.role === 'admin' || currentUser?.role === 'super_admin';

        if (isEditing && currentVoucherId) {
          if (!isAdmin && !can('treasury', 'update') && !can('treasury', 'manage')) {
              showToast('ليس لديك صلاحية تعديل سندات القبض', 'error');
              setLoading(false);
              return;
          }

          const explicitEditOrgId = currentSelectedOrgId || organization?.id || (currentUser as any)?.organization_id;
          const editOrgId =
            getActiveOrgIdSync(explicitEditOrgId) ||
            (await resolveActiveOrgId(explicitEditOrgId));
          if (!editOrgId) {
              throw new Error('تعذر تحديد المنظمة النشطة لتعديل سند القبض.');
          }

          // 1. تحديث بيانات السند في قاعدة البيانات وجلب بياناته المحدثة
          const { data: voucherData, error: vErr } = await supabase
              .from('receipt_vouchers')
              .update({
                  receipt_date: formData.date,
                  customer_id: formData.customerId,
                  amount: Number(formData.amount),
                  treasury_account_id: formData.treasuryId,
                  notes: formData.notes,
                  payment_method: formData.paymentMethod,
                  currency: formData.currency,
                  exchange_rate: formData.exchangeRate,
                  cost_center_id: formData.costCenterId || null,
                  voucher_number: voucherNumber // تحديث رقم السند إذا تم إدخاله يدوياً
              })
              .eq('id', currentVoucherId)
              .eq('organization_id', editOrgId)
              .select()
              .single();

          if (vErr) throw vErr;

          // 🚀 استدعاء المحرك المحاسبي الموحد بدلاً من التعديل اليدوي الخطير مع فحص الخطأ إلزامياً
          const customerAcc = getSystemAccount('CUSTOMERS');
          if (!customerAcc) {
              throw new Error('لم يتم العثور على حساب العملاء في الدليل المحاسبي.');
          }
          const { error: editRpcError } = await supabase.rpc('approve_receipt_voucher', {
              p_voucher_id: currentVoucherId,
              p_credit_account_id: customerAcc.id
          });
          if (editRpcError) {
              throw new Error('تعذر ترحيل/تحديث القيد المحاسبي لسند القبض: ' + editRpcError.message);
          }

          showToast('تم تعديل سند القبض ومزامنة قيده بنجاح ✅', 'success');
          
          // 🚀 إصلاح: التوقف هنا بعد التعديل لمنع تنفيذ كود الإدراج (Insert) بالأسفل
          isSubmittingRef.current = false;
          setLoading(false);
          navigate('/receipt-vouchers-list');
          return;
        }

        if (!isAdmin && !can('treasury', 'create') && !can('treasury', 'receipt_create')) {
            showToast('ليس لديك صلاحية إنشاء سندات قبض', 'error');
            setLoading(false);
            return;
        }

        // استخدام الدالة الموحدة لجلب حساب العملاء
        const customerAcc = getSystemAccount('CUSTOMERS');

        if (!customerAcc) {
            showToast('لم يتم العثور على حساب "العملاء" في الدليل المحاسبي.', 'error');
            setLoading(false);
            return;
        }

        // جلب معرف المنظمة مع صمام أمان موحد
        const explicitOrgId = currentSelectedOrgId || organization?.id || (currentUser as any)?.organization_id;
        const orgId =
          getActiveOrgIdSync(explicitOrgId) ||
          (await resolveActiveOrgId(explicitOrgId)) ||
          (await supabase.from('organizations').select('id').limit(1).single()).data?.id;

        // 1. حفظ سند القبض
        const { data: voucherData, error: voucherError } = await supabase.from('receipt_vouchers').insert({
            voucher_number: voucherNumber,
            receipt_date: formData.date,
            customer_id: formData.customerId,
            amount: formData.amount,
            treasury_account_id: formData.treasuryId,
            notes: formData.notes,
            payment_method: formData.paymentMethod,
            currency: formData.currency,
            exchange_rate: formData.exchangeRate,
            cost_center_id: formData.costCenterId || null,
            organization_id: orgId
        }).select().single();

        if (voucherError) {
            // 🛡️ صمام أمان: منع التكرار بناءً على القيد الفريد في قاعدة البيانات
            if (voucherError.code === '23505') {
                throw new Error('رقم السند هذا مسجل مسبقاً. يرجى استخدام رقم آخر أو تعديل السند الحالي.');
            }
            throw voucherError;
        }

        // 1.5. رفع المرفقات بالتوازي (إذا وجدت)
        if (attachments.length > 0 && voucherData) {
            const { failedFiles } = await uploadVoucherAttachments(voucherData.id, attachments, 'receipt_voucher_attachments');
            for (const failed of failedFiles) {
                showToast(`تم حفظ السند ولكن فشل رفع المرفق: ${failed.name}. السبب: ${failed.error}`, 'warning');
            }
        }

        // 🛡️ فحص مسار وسلسلة الاعتمادات لسند القبض قبل ترحيل القيد
        try {
          const approval = await ApprovalWorkflowService.checkAndSubmit({
            orgId: orgId || '',
            docType: 'RECEIPT_VOUCHER',
            amount: Number(formData.amount || 0),
            docId: voucherData.id,
            docRef: voucherNumber,
            requesterName: currentUser?.name || (currentUser as any)?.full_name || 'مسؤول القبض والخزينة'
          });

          if (approval.requires_approval) {
            await supabase
              .from('receipt_vouchers')
              .update({
                status: 'pending_approval',
                notes: `[معلق للاعتماد: ${approval.workflow_name}] ${formData.notes || ''}`.trim()
              })
              .eq('id', voucherData.id);

            showToast(`تم حفظ سند القبض وتوجيهه للاعتماد بموجب مسار "${approval.workflow_name}". لن يؤثر على الخزينة أو كشف العميل إلا بعد الاعتماد ⏳`, 'warning');
            handleNew();
            setAttachments([]);
            setErrors({});
            setLoading(false);
            isSubmittingRef.current = false;
            return;
          }
        } catch (appErr) {
          logger.warn('Approval workflow check notice for receipt voucher:', appErr);
        }

        // 2. إنشاء القيد المحاسبي (محاولة استخدام الدالة الآمنة، ثم البديل اليدوي)
        try {
            const { error: rpcError } = await supabase.rpc('approve_receipt_voucher', { p_voucher_id: voucherData.id, p_credit_account_id: customerAcc.id });
            if (rpcError) throw rpcError;
            await ensureDocumentJournalOrgSync('receipt_vouchers', voucherData.id, orgId);
        } catch (err) {
            logger.warn("RPC failed, falling back to manual entry:", err);
            const customerName = customer?.name ? `${customer.name} - ` : '';
            const fullDesc = `${customerName}${formData.notes || `سند قبض رقم ${voucherNumber}`}`;
            // في حال فشل الدالة (مثلاً غير موجودة)، نقوم بإنشاء القيد يدوياً لضمان سلامة البيانات
            await addEntry({
                date: formData.date,
                reference: voucherNumber,
                description: fullDesc,
                lines: [
                    { account_id: formData.treasuryId, accountId: formData.treasuryId, debit: formData.amount, credit: 0, description: `سند قبض رقم ${voucherNumber}` },
                    { account_id: customerAcc.id, accountId: customerAcc.id, debit: 0, credit: formData.amount, description: fullDesc, costCenterId: formData.costCenterId || null }
                ]
            });

            // ربط السند بمعرف القيد المنشأ فوراً
            try {
              const { data: createdJe } = await supabase
                .from('journal_entries')
                .select('id')
                .eq('organization_id', orgId)
                .eq('reference', voucherNumber)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();

              if (createdJe?.id) {
                await supabase
                  .from('receipt_vouchers')
                  .update({ related_journal_entry_id: createdJe.id })
                  .eq('id', voucherData.id)
                  .eq('organization_id', orgId);
              }
            } catch (linkErr) {
              logger.warn("Non-blocking voucher journal link error:", linkErr);
            }
        }

        await refreshData?.();
        showToast('تم حفظ سند القبض وترحيل القيد بنجاح ✅', 'success');
        handleNew();
        setAttachments([]);
        setErrors({});

    } catch (error) {
        showToast('خطأ: ' + error.message, 'error');
    } finally {
        isSubmittingRef.current = false;
        setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in">
      <div className={voucherToPrint ? 'print:hidden' : ''}>
      {/* شريط الأدوات */}
      <div className="flex items-center justify-between bg-white p-4 rounded-xl shadow-sm border border-slate-200">
        <div className="flex items-center gap-2">
          <button onClick={handlePrevious} className="p-2 hover:bg-slate-100 rounded-full text-slate-600" title="السابق">
            <ArrowRight className="w-5 h-5" />
          </button>
          <button onClick={handleNext} className="p-2 hover:bg-slate-100 rounded-full text-slate-600" title="التالي">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="h-6 w-px bg-slate-300 mx-2"></div>
          <button onClick={handleNew} className="flex items-center gap-2 px-4 py-2 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 font-bold text-sm">
            <Plus className="w-4 h-4" />
            <span>سند جديد</span>
          </button>
          <button onClick={handlePrint} className="flex items-center gap-2 px-4 py-2 bg-slate-50 text-slate-600 rounded-lg hover:bg-slate-100 font-bold text-sm" title="طباعة السند الحالي">
            <Printer className="w-4 h-4" />
            <span>طباعة</span>
          </button>
          <button onClick={handleWhatsApp} className="flex items-center gap-2 px-4 py-2 bg-green-50 text-green-600 rounded-lg hover:bg-green-100 font-bold text-sm" title="إرسال عبر واتساب">
            <MessageCircle className="w-4 h-4" />
            <span>واتساب</span>
          </button>
        </div>

        <div className="flex items-center gap-4">
           <div className="relative">
             <Search className="w-4 h-4 absolute right-3 top-3 text-slate-400" />
             <select 
               className="pl-4 pr-10 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500 outline-none appearance-none bg-white w-64"
               onChange={(e) => {
                 const v = receiptVouchers.find(v => v.id === e.target.value);
                 if(v) loadVoucher(v);
               }}
               value={currentVoucherId || ''}
             >
               <option value="">بحث عن سند...</option>
               {receiptVouchers.map(v => (
                 <option key={v.id} value={v.id}>{v.voucherNumber || v.voucher_number} - {v.amount}</option>
               ))}
             </select>
           </div>
        </div>
      </div>

      <div className="flex justify-between items-center">
        <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <ArrowDownLeft className="text-blue-600" /> {isEditing ? 'تعديل سند قبض' : 'سند قبض جديد'}
        </h2>
      </div>

      <form 
        onSubmit={handleSave} 
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA') {
            e.preventDefault();
          }
        }}
        className="bg-white p-8 rounded-xl shadow-sm border border-slate-200 space-y-6"
      >
        
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* العميل */}
            <div>
                <div className="flex justify-between items-center mb-1">
                    <label className="block text-sm font-bold text-slate-700">استلم من العميل</label>
                    {formData.customerId && (
                        <span className="text-xs font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-lg border border-blue-100 animate-in fade-in slide-in-from-top-1">
                            الرصيد الحالي: {dynamicBalance !== null ? dynamicBalance.toLocaleString() : 'جاري الحساب...'} {formData.currency}
                        </span>
                    )}
                </div>
                {/* حقل البحث السريع عن العميل */}
                <div className="relative mb-2">
                    <Search className="w-4 h-4 absolute right-3 top-2.5 text-slate-400" />
                    <input 
                        type="text"
                        placeholder="بحث عن عميل بالاسم..."
                        value={customerSearchTerm}
                        onChange={(e) => setCustomerSearchTerm(e.target.value)}
                        className="w-full border border-slate-300 rounded-lg px-4 py-2 pr-10 focus:ring-2 focus:ring-blue-500 outline-none text-sm bg-slate-50"
                    />
                </div>
                <div className="relative">
                    <select 
                        value={formData.customerId}
                        onChange={(e) => setFormData({...formData, customerId: e.target.value})}
                        className={`w-full border rounded-lg px-4 py-3 focus:outline-none appearance-none ${errors.partyId ? 'border-red-500 focus:border-red-500' : 'border-slate-300 focus:border-blue-500'}`}
                    >
                        <option value="">اختر العميل...</option>
                        {filteredCustomers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                    <User className="absolute left-3 top-3.5 text-slate-400" size={18} />
                </div>
                {errors.partyId && <p className="text-red-500 text-xs mt-1">{errors.partyId}</p>}
            </div>

            {/* حساب القبض */}
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">إلى حساب (الخزينة/البنك)</label>
                <div className="relative">
                    <select 
                        value={formData.treasuryId}
                        onChange={(e) => setFormData({...formData, treasuryId: e.target.value})}
                        className={`w-full border rounded-lg px-4 py-3 focus:outline-none appearance-none ${errors.treasuryAccountId ? 'border-red-500 focus:border-red-500' : 'border-slate-300 focus:border-blue-500'}`}
                    >
                        <option value="">اختر الحساب...</option>
                        {treasuryAccounts.map(acc => <option key={acc.id} value={acc.id}>{acc.name} ({acc.code})</option>)}
                    </select>
                    <Building2 className="absolute left-3 top-3.5 text-slate-400" size={18} />
                </div>
                {errors.treasuryAccountId && <p className="text-red-500 text-xs mt-1">{errors.treasuryAccountId}</p>}
            </div>

            {/* المبلغ */}
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">المبلغ</label>
                <div className="relative">
                    <input 
                        type="number" 
                        min="0"
                        step="any"
                        value={formData.amount}
                        onChange={(e) => setFormData({...formData, amount: parseFloat(e.target.value)})}
                        className={`w-full border rounded-lg px-4 py-3 focus:outline-none font-mono text-lg font-bold ${errors.amount ? 'border-red-500 focus:border-red-500' : 'border-slate-300 focus:border-blue-500'}`}
                    />
                    <Wallet className="absolute left-3 top-3.5 text-slate-400" size={18} />
                </div>
                {errors.amount && <p className="text-red-500 text-xs mt-1">{errors.amount}</p>}
            </div>

            {/* التاريخ */}
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">التاريخ</label>
                <div className="relative">
                    <input 
                        type="date" 
                        value={formData.date}
                        onChange={(e) => setFormData({...formData, date: e.target.value})}
                        className={`w-full border rounded-lg px-4 py-3 focus:outline-none ${errors.date ? 'border-red-500 focus:border-red-500' : 'border-slate-300 focus:border-blue-500'}`}
                    />
                    <Calendar className="absolute left-3 top-3.5 text-slate-400" size={18} />
                </div>
                {errors.date && <p className="text-red-500 text-xs mt-1">{errors.date}</p>}
            </div>

            {/* مركز التكلفة */}
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">مركز التكلفة</label>
                <div className="relative">
                    <select 
                        value={formData.costCenterId}
                        onChange={(e) => setFormData({...formData, costCenterId: e.target.value})}
                        className="w-full border border-slate-300 rounded-lg px-4 py-3 focus:outline-none focus:border-blue-500 appearance-none"
                    >
                        <option value="">بدون مركز تكلفة</option>
                        {costCenters.map(cc => <option key={cc.id} value={cc.id}>{cc.name}</option>)}
                    </select>
                    <Layers className="absolute left-3 top-3.5 text-slate-400" size={18} />
                </div>
            </div>

            {/* رقم السند */}
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">رقم السند (اختياري)</label>
                <input 
                    type="text" 
                    value={formData.voucherNumber}
                    onChange={(e) => setFormData({...formData, voucherNumber: e.target.value})}
                    placeholder="تلقائي"
                    className="w-full border border-slate-300 rounded-lg px-4 py-3 focus:outline-none focus:border-blue-500"
                />
            </div>

            {/* طريقة الدفع */}
            <div>
                <label className="block text-sm font-bold text-slate-700 mb-1">طريقة الدفع</label>
                <select 
                    value={formData.paymentMethod}
                    onChange={(e) => setFormData({...formData, paymentMethod: e.target.value})}
                    className="w-full border border-slate-300 rounded-lg px-4 py-3 focus:outline-none focus:border-blue-500 appearance-none"
                    required
                >
                    <option value="cash">نقدي</option>
                    <option value="cheque">شيك</option>
                    <option value="transfer">تحويل بنكي</option>
                    <option value="card">شبكة/بطاقة</option>
                    <option value="other">أخرى</option>
                </select>
            </div>

            {/* العملة وسعر الصرف */}
            <div className="space-y-2">
                <label className="text-sm font-bold text-slate-700 flex items-center gap-2">
                    <CircleDollarSign className="text-green-500" size={16} /> العملة
                </label>
                <div className="flex gap-2">
                    <select 
                        value={formData.currency}
                        onChange={(e) => setFormData({...formData, currency: e.target.value})}
                        className="w-2/3 border border-slate-300 rounded-lg px-3 py-3 text-sm focus:border-blue-500 outline-none bg-white appearance-none"
                    >
                        <option value="EGP">EGP</option>
                        <option value="SAR">SAR</option>
                        <option value="USD">USD</option>
                        <option value="EUR">EUR</option>
                    </select>
                    <input 
                        type="number" 
                        value={formData.exchangeRate}
                        onChange={(e) => setFormData({...formData, exchangeRate: parseFloat(e.target.value)})}
                        className="w-1/3 border border-slate-300 rounded-lg px-3 py-3 text-sm focus:border-blue-500 outline-none text-center font-bold"
                        placeholder="سعر الصرف"
                        step="0.01"
                    />
                </div>
            </div>

            {/* Attachment */}
            <div className="md:col-span-2">
                <label className="block text-sm font-bold text-slate-700 mb-1">إرفاق ملف (صورة شيك، إيصال...)</label>
                <div className="relative border-2 border-dashed border-slate-200 rounded-lg p-4 text-center">
                    <input 
                        type="file" 
                        multiple
                        onChange={(e) => setAttachments(prev => [...prev, ...Array.from(e.target.files || [])])} 
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" 
                    />
                    <div className="flex flex-col items-center justify-center">
                        <Upload size={24} className="text-slate-400 mb-2" />
                        <p className="text-sm text-slate-500">اسحب الملفات إلى هنا أو اضغط للاختيار</p>
                    </div>
                </div>
                {attachments.length > 0 && (
                    <div className="mt-2 space-y-1">
                        {attachments.map((file, index) => (
                            <div key={index} className="flex items-center justify-between text-xs bg-slate-100 p-1 px-2 rounded border border-slate-200">
                                <span className="truncate max-w-[200px] text-slate-600">{file.name}</span>
                                <button type="button" onClick={() => setAttachments(prev => prev.filter((_, i) => i !== index))} className="text-red-500 hover:text-red-700">
                                    <X size={14} />
                                </button>
                            </div>
                        ))}
                    </div>
                )}

                {/* عرض المرفقات المحفوظة */}
                {existingAttachments.length > 0 && (
                    <div className="mt-4 space-y-2">
                        <label className="block text-xs font-bold text-slate-500">المرفقات المحفوظة سابقاً:</label>
                        {existingAttachments.map((file) => (
                            <div key={file.id} className="flex items-center justify-between bg-slate-50 p-3 rounded-lg border border-slate-200">
                                <div className="flex items-center gap-2">
                                    <Paperclip size={16} className="text-slate-500" />
                                    <span className="text-sm text-slate-700">{file.file_name}</span>
                                </div>
                                <button type="button" onClick={() => previewAttachment(file.file_path)} className="text-slate-600 hover:text-slate-800 p-1 flex items-center gap-1 text-xs font-bold">
                                    <Eye size={14} /> معاينة
                                </button>
                                <button type="button" onClick={() => downloadAttachment(file.file_path, file.file_name)} className="text-blue-600 hover:text-blue-800 p-1 flex items-center gap-1 text-xs font-bold">
                                    <Download size={14} /> تحميل
                                </button>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* ملاحظات */}
            <div className="md:col-span-2">
                <label className="block text-sm font-bold text-slate-700 mb-1">البيان / ملاحظات</label>
                <div className="relative">
                    <textarea 
                        value={formData.notes}
                        onChange={(e) => setFormData({...formData, notes: e.target.value})}
                        className="w-full border border-slate-300 rounded-lg px-4 py-3 focus:outline-none focus:border-blue-500"
                        rows={3}
                        placeholder="عبارة عن..."
                    ></textarea>
                    <FileText className="absolute left-3 top-3.5 text-slate-400" size={18} />
                </div>
            </div>
        </div>

        <div className="pt-4 border-t border-slate-100 flex justify-end">
            <button 
                type="button"
                onClick={handlePrint}
                className="bg-slate-800 text-white px-6 py-3 rounded-xl font-bold hover:bg-slate-700 flex items-center gap-2 shadow-lg transition-all transform hover:-translate-y-1 ml-4"
            >
                <Printer size={20} />
                طباعة السند
            </button>
            <button 
                type="submit" 
                disabled={loading}
                className="bg-blue-600 text-white px-8 py-3 rounded-xl font-bold hover:bg-blue-700 flex items-center gap-2 shadow-lg shadow-blue-200 transition-all transform hover:-translate-y-1"
            >
                {loading ? <Loader2 className="animate-spin" /> : <Save size={20} />}
                {isEditing ? 'حفظ التعديلات' : 'حفظ السند وترحيل القيد'}
            </button>
        </div>

      </form>
      </div>
      
      <ReceiptVoucherPrint voucher={voucherToPrint} companySettings={companySettings} />
    </div>
  );
};

export default ReceiptVoucherForm;
