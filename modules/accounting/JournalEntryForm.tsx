import { logger } from '../../utils/logger';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Plus, Trash2, Save, Wand2, Loader2, BookPlus, Building, Info, Upload, X, Copy, Search, AlertTriangle } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { analyzeTransactionText } from '../../services/geminiService';
import SearchableSelect from '../../components/SearchableSelect';
import SupplierSearchSelect from '../../components/SupplierSearchSelect';
import EmployeeSearchSelect from '../../components/EmployeeSearchSelect';
import AddAccountModal from './AddAccountModal';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../../supabaseClient';
import { useToastNotification } from '../../utils/toastUtils';
import { JournalEntryLine, Account } from '../../types';
import { createJournalEntrySchema } from '../../utils/validationSchemas';
import { ApprovalWorkflowService } from '../../services/approvalWorkflowService';
import { getActiveOrgIdSync, resolveActiveOrgId } from '../../services/tenantContext';
import { getLocalDateString } from '../../utils/formatters';
import { invalidateGeneralLedger } from '../../services/queryClient';
import { invalidateBalanceCache } from '../../services/balanceService';
import { detectAccountPartyRule } from '../../utils/journalLineParty';
const JournalEntryForm = () => {
  const { accounts, costCenters, suppliers, customers, employees, assets, getSystemAccount, addEntry, can, currentUser, refreshData } = useAccounting();
  const [date, setDate] = useState(getLocalDateString());
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState<Partial<JournalEntryLine>[]>([
    { account_id: '', description: '', debit: 0, credit: 0, cost_center_id: '', party_type: null, party_id: null },
    { account_id: '', description: '', debit: 0, credit: 0, cost_center_id: '', party_type: null, party_id: null },
  ]);
  const [attachments, setAttachments] = useState<File[]>([]);
  const [aiPrompt, setAiPrompt] = useState('');
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitLockRef = useRef(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [errors, setErrors] = useState<any>({});
  const toast = useToastNotification();

  const [duplicatedFromRef, setDuplicatedFromRef] = useState<string | null>(null);
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);
  const [templateSearchTerm, setTemplateSearchTerm] = useState('');
  const [recentEntries, setRecentEntries] = useState<any[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(false);

  const location = useLocation();
  const navigate = useNavigate();

  // ترتيب الحسابات حسب الكود لتسهيل الاختيار
  const sortedAccounts = useMemo(() => {
    return [...accounts].sort((a, b) => a.code.localeCompare(b.code));
  }, [accounts]);

  // التحقق من وجود قيد للتعديل أو للتكرار
  useEffect(() => {
    if (location.state?.entryToEdit) {
      const { entryToEdit } = location.state;
      setEditingId(entryToEdit.id);
      setDate(entryToEdit.date);
      setDescription(entryToEdit.description);
      setReference(entryToEdit.reference || '');
      setDuplicatedFromRef(null);
      
      // إصلاح: التحقق من وجود الأسطر والتعامل مع التسميات المختلفة للحقول
      const linesData = entryToEdit.lines || [];
      const formattedLines = linesData.map((line: Record<string, any>) => ({
        account_id: line.accountId || line.account_id || '',
        description: line.description || '',
        debit: line.debit || 0,
        credit: line.credit || 0,
        cost_center_id: line.costCenterId || line.cost_center_id || '',
        party_type: line.partyType || line.party_type || null,
        party_id: line.partyId || line.party_id || null
      }));
      setLines(formattedLines);
    } else if (location.state?.entryToDuplicate) {
      const { entryToDuplicate } = location.state;
      setEditingId(null);
      setDate(getLocalDateString());
      setDescription(entryToDuplicate.description || '');
      setReference('');
      setDuplicatedFromRef(entryToDuplicate.reference || 'قيد سابق');
      
      const linesData = entryToDuplicate.lines || [];
      const formattedLines = linesData.map((line: Record<string, any>) => ({
        account_id: line.accountId || line.account_id || '',
        description: line.description || '',
        debit: line.debit || 0,
        credit: line.credit || 0,
        cost_center_id: line.costCenterId || line.cost_center_id || '',
        party_type: line.partyType || line.party_type || null,
        party_id: line.partyId || line.party_id || null
      }));
      if (formattedLines.length > 0) {
        setLines(formattedLines);
      }
      toast.info(`تم استنساخ أطراف القيد (${entryToDuplicate.reference || ''}) بنجاح. يمكنك الآن تعديل الأرقام والبيان.`);
    }
  }, [location.state]);

  const fetchRecentEntries = async (queryText: string = '') => {
    setLoadingRecent(true);
    try {
      const orgId = getActiveOrgIdSync((currentUser as any)?.organization_id) || await resolveActiveOrgId((currentUser as any)?.organization_id);

      let q = supabase
        .from('journal_entries')
        .select(`
          id,
          reference,
          description,
          transaction_date,
          status,
          journal_lines (
            id,
            account_id,
            description,
            debit,
            credit,
            cost_center_id,
            party_type,
            party_id
          )
        `)
        .order('transaction_date', { ascending: false })
        .limit(25);

      if (orgId) {
        q = q.or(`organization_id.eq.${orgId},organization_id.is.null`);
      }

      if (queryText.trim()) {
        q = q.or(`reference.ilike.%${queryText.trim()}%,description.ilike.%${queryText.trim()}%`);
      }

      const { data, error } = await q;
      if (error) throw error;
      setRecentEntries(data || []);
    } catch (err) {
      logger.error(err);
      toast.error('حدث خطأ أثناء تحميل القيود السابقة');
    } finally {
      setLoadingRecent(false);
    }
  };

  const handleOpenTemplateModal = () => {
    setIsTemplateModalOpen(true);
    fetchRecentEntries(templateSearchTerm);
  };

  const handleSelectTemplate = (ent: Record<string, any>) => {
    setEditingId(null);
    setDate(getLocalDateString());
    setDescription(ent.description || '');
    setReference('');
    setDuplicatedFromRef(ent.reference || 'قيد سابق');

    const linesData = ent.journal_lines || [];
    const formattedLines = linesData.map((line: Record<string, any>) => ({
      account_id: line.account_id || '',
      description: line.description || '',
      debit: line.debit || 0,
      credit: line.credit || 0,
      cost_center_id: line.cost_center_id || '',
      party_type: line.party_type || null,
      party_id: line.party_id || null
    }));

    if (formattedLines.length > 0) {
      setLines(formattedLines);
    }
    setIsTemplateModalOpen(false);
    toast.success(`تم استنساخ أطراف القيد (${ent.reference || ''}) بنجاح. يمكنك الآن تعديل الأرقام والبيان.`);
  };

  const handleLineChange = (index: number, field: keyof JournalEntryLine, value: unknown) => {
    const newLines = [...lines];
    
    let processedValue = value;
    if (field === 'debit' || field === 'credit') {
        // السماح بالقيم النصية أثناء الكتابة لمنع مشاكل العلامة العشرية والمسح
        if (value === '' || /^\d*\.?\d*$/.test(String(value || ''))) {
            processedValue = value;
        } else {
            return;
        }
    }

    if (field === 'account_id') {
      const nextAccId = String(processedValue || '');
      const nextAcc = accounts.find(a => a.id === nextAccId);
      const nextRule = detectAccountPartyRule(nextAcc, getSystemAccount);
      const prevType = newLines[index]?.party_type || null;
      const nextType = nextRule ? nextRule.partyType : null;
      newLines[index] = {
        ...newLines[index],
        account_id: nextAccId,
        party_type: nextType,
        party_id: prevType === nextType ? (newLines[index]?.party_id || null) : null,
      };
      setLines(newLines);
      return;
    }

    newLines[index] = { ...newLines[index], [field]: processedValue };
    setLines(newLines);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      setAttachments(prev => [...prev, ...Array.from(e.target.files || [])]);
    }
  };

  const addLine = () => {
    setLines([...lines, { account_id: '', description: '', debit: 0, credit: 0, cost_center_id: '', party_type: null, party_id: null }]);
  };

  const removeLine = (index: number) => {
    if (lines.length > 2) {
      setLines(lines.filter((_, i) => i !== index));
    }
  };

  const totals = lines.reduce<{ debit: number; credit: number }>(
    (acc, line) => ({
      debit: acc.debit + (Number(line.debit) || 0),
      credit: acc.credit + (Number(line.credit) || 0),
    }),
    { debit: 0, credit: 0 }
  );

  const isBalanced = Math.abs(totals.debit - totals.credit) <= 0.005 && totals.debit > 0;

  // فحص استرشادي خفيف (غير مانع للحفظ) ينبه المحاسب بصرياً إذا أُدرج نفس الحساب في أكثر من سطر بنفس الاتجاه
  const isDuplicateOnSameSide = (currentIndex: number): boolean => {
    const currentLine = lines[currentIndex];
    if (!currentLine?.account_id) return false;
    const curDebit = Number(currentLine.debit || 0);
    const curCredit = Number(currentLine.credit || 0);
    if (curDebit === 0 && curCredit === 0) return false;

    return lines.some((otherLine, otherIdx) => {
      if (otherIdx === currentIndex || !otherLine?.account_id) return false;
      if (otherLine.account_id !== currentLine.account_id) return false;

      const otherDebit = Number(otherLine.debit || 0);
      const otherCredit = Number(otherLine.credit || 0);

      // نفس الحساب وله قيمة في نفس الجانب (مدين مع مدين، أو دائن مع دائن) — مع استثناء اختلاف الطرف في القيود المركبة
      if ((currentLine.party_id || otherLine.party_id) && currentLine.party_id !== otherLine.party_id) return false;
      if (curDebit > 0 && otherDebit > 0) return true;
      if (curCredit > 0 && otherCredit > 0) return true;
      return false;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || isSubmitting) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    setErrors({});

    if (editingId) {
        if (!can('accounting', 'update')) {
            toast.error('ليس لديك صلاحية تعديل القيود');
            submitLockRef.current = false;
            setIsSubmitting(false);
            return;
        }
    } else {
        if (!can('accounting', 'create')) {
            toast.error('ليس لديك صلاحية إنشاء قيود');
            submitLockRef.current = false;
            setIsSubmitting(false);
            return;
        }
    }

    try {
      // 1. تجميع البيانات للتحقق
      const validationData = {
        reference: reference.trim() || `MAN-${Date.now().toString().slice(-6)}`,
        description: description,
        date: date,
        lines: lines.map(l => ({
          accountId: l.account_id,
          debit: Number(l.debit || 0),
          credit: Number(l.credit || 0),
          description: (l.description || '').trim() || description,
          costCenterId: l.cost_center_id || null,
          partyType: l.party_type || null,
          partyId: l.party_id || null
        }))
      };

      // 2. التحقق باستخدام Zod
      const result = createJournalEntrySchema.safeParse(validationData);

      if (!result.success) {
        const formattedErrors: Record<string, string> = {};
        result.error.issues.forEach(issue => {
          const pathKey = issue.path.join('.');
          formattedErrors[pathKey] = issue.message;
        });
        setErrors(formattedErrors);
        toast.error('يرجى تصحيح الأخطاء في النموذج.');
        submitLockRef.current = false;
        setIsSubmitting(false);
        return;
      }

      // 2.5 التحقق من إلزامية تحديد الطرف (مورد / عميل / موظف) في سطور حسابات الأستاذ المساعد
      const partyErrors: Record<string, string> = {};
      lines.forEach((l, idx) => {
        const acc = accounts.find(a => a.id === l.account_id);
        const rule = detectAccountPartyRule(acc, getSystemAccount);
        if (rule?.required && !l.party_id) {
          partyErrors[`lines.${idx}.party_id`] = `يرجى اختيار ${rule.label} لهذا الطرف`;
        }
      });
      if (Object.keys(partyErrors).length > 0) {
        setErrors(partyErrors);
        toast.error('يرجى تحديد الطرف المرتبط (مورد / عميل / موظف) في السطور المطلوبة.');
        submitLockRef.current = false;
        setIsSubmitting(false);
        return;
      }

      // 3. البيانات صالحة، استمر في الحفظ
      const fallbackOrgId = (currentUser as any)?.organization_id || (currentUser as any)?.user_metadata?.org_id;
      const userOrgId = getActiveOrgIdSync(fallbackOrgId) || await resolveActiveOrgId(fallbackOrgId);
      const finalReference = reference.trim() || `MAN-${Date.now().toString().slice(-6)}`;

      // 🛡️ فحص مسار وسلسلة الاعتمادات لقيود اليومية اليدوية
      const totalAmount = lines.reduce((sum, l) => sum + Number(l.debit || 0), 0);
      let requiresApproval = false;
      let workflowName = '';

      try {
        const approval = await ApprovalWorkflowService.checkAndSubmit({
          orgId: userOrgId || '',
          docType: 'JOURNAL_ENTRY',
          amount: totalAmount,
          docId: editingId || crypto.randomUUID(),
          docRef: result.data.reference || finalReference,
          requesterName: (currentUser as any)?.name || (currentUser as any)?.full_name || 'محاسب النظام'
        });
        requiresApproval = Boolean(approval.requires_approval);
        workflowName = approval.workflow_name || '';
      } catch (appErr) {
        logger.warn('Approval workflow check failed for journal entry:', appErr);
        if (currentUser?.role !== 'demo') {
          throw new Error('تعذر التحقق من صلاحية ومسار الاعتماد للقيد على الخادم.');
        }
      }

      const targetStatus: 'draft' | 'posted' = requiresApproval ? 'draft' : 'posted';
      const targetDescription = requiresApproval
        ? `[قيد معلق للاعتماد: ${workflowName}] ${result.data.description || ''}`.trim()
        : result.data.description;

      if (editingId && currentUser?.role !== 'demo' && userOrgId) {
        // 🔒 تعديل ذري بالكامل داخل Transaction واحدة عبر Postgres RPC لمنع ضياع القيد
        const { error: rpcError } = await supabase.rpc('update_journal_entry_atomic', {
          p_entry_id: editingId,
          p_org_id: userOrgId,
          p_date: result.data.date,
          p_reference: result.data.reference,
          p_description: targetDescription,
          p_status: targetStatus,
          p_lines: lines.map(l => ({
            account_id: l.account_id,
            description: (l.description || '').trim() || result.data.description,
            debit: Number(l.debit || 0),
            credit: Number(l.credit || 0),
            cost_center_id: l.cost_center_id || null,
            party_type: l.party_id ? (l.party_type || null) : null,
            party_id: l.party_id || null,
          })),
        });
        if (rpcError) throw rpcError;
        invalidateGeneralLedger(userOrgId);
        invalidateBalanceCache(userOrgId);
        await refreshData?.();

        if (requiresApproval) {
          toast.warning(`تم تعديل القيد وحفظه كمسودة للاعتماد بموجب مسار "${workflowName}" ⏳`);
        } else {
          toast.success('تم تعديل القيد بنجاح.');
        }
        return navigate('/general-journal');
      }

      if (requiresApproval) {
        await addEntry({
          date: result.data.date,
          reference: result.data.reference,
          description: targetDescription,
          lines: lines.map(l => ({
            accountId: l.account_id,
            description: (l.description || '').trim() || targetDescription,
            debit: Number(l.debit || 0),
            credit: Number(l.credit || 0),
            costCenterId: l.cost_center_id || null,
            party_type: l.party_id ? (l.party_type || null) : null,
            party_id: l.party_id || null
          })),
          status: 'draft',
          attachments
        });

        toast.warning(`تم حفظ القيد كمسودة وتوجيهه للاعتماد بموجب مسار "${workflowName}" ⏳`);
        return navigate('/general-journal');
      }

      // استخدام البيانات التي تم التحقق منها
      await addEntry({
        date: result.data.date,
        reference: result.data.reference,
        description: result.data.description,
        lines: lines.map(l => ({
          accountId: l.account_id,
          description: (l.description || '').trim() || result.data.description,
          debit: Number(l.debit || 0),
          credit: Number(l.credit || 0),
          costCenterId: l.cost_center_id || null,
          party_type: l.party_id ? (l.party_type || null) : null,
          party_id: l.party_id || null
        })),
        status: 'posted',
        attachments
      });

        toast.success(editingId ? "تم تعديل القيد بنجاح." : "تم ترحيل القيد بنجاح إلى دفتر اليومية.");
        
        // إذا كان تعديلاً، نعود لدفتر اليومية
        if (editingId) return navigate('/general-journal');

        // إذا كان جديداً، نفرغ النموذج
        setEditingId(null);
        setDescription('');
        setReference('');
        setLines([
            { account_id: '', description: '', debit: 0, credit: 0, cost_center_id: '', party_type: null, party_id: null },
            { account_id: '', description: '', debit: 0, credit: 0, cost_center_id: '', party_type: null, party_id: null },
        ]);
        setAttachments([]);
    } catch (error) {
        toast.error(error.message || "حدث خطأ أثناء حفظ القيد");
    } finally {
        submitLockRef.current = false;
        setIsSubmitting(false);
    }
  };

  const handleAiAssist = async () => {
    if (!aiPrompt.trim()) return;
    setIsAiLoading(true);
    try {
        const result = await analyzeTransactionText(aiPrompt, accounts);
        if (result && result.lines) {
            setDescription(result.description || aiPrompt);
            
            const newLines: Partial<JournalEntryLine>[] = result.lines.map((l: Record<string, any>) => {
                const acc = accounts.find(a => a.code === l.accountCode);
                const rule = detectAccountPartyRule(acc, getSystemAccount);
                return {
                    account_id: acc ? acc.id : '',
                    description: l.description || '',
                    debit: l.debit || 0,
                    credit: l.credit || 0,
                    cost_center_id: '',
                    party_type: rule ? rule.partyType : null,
                    party_id: null
                };
            });
            
            while(newLines.length < 2) {
                newLines.push({ account_id: '', description: '', debit: 0, credit: 0, cost_center_id: '', party_type: null, party_id: null });
            }

            setLines(newLines);
        }
    } catch (e) {
        toast.error("حدث خطأ أثناء الاتصال بالمساعد الذكي.");
    } finally {
        setIsAiLoading(false);
    }
  };

  const handleAccountAdded = (newAccount: Account) => {
    if (newAccount.is_group) return;
    const emptyIndex = lines.findIndex(line => !line.account_id || line.account_id === '');
    if (emptyIndex >= 0) {
        handleLineChange(emptyIndex, 'account_id' as any, newAccount.id);
    } else {
        setLines(prev => [...prev, { account_id: newAccount.id, debit: 0, credit: 0, cost_center_id: '' }]);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h2 className="text-2xl font-bold text-slate-800">
            {editingId ? 'تعديل قيد يومية' : duplicatedFromRef ? 'تكرار قيد يومية (قيد جديد)' : 'قيد يومية جديد'}
          </h2>
          <p className="text-slate-500">
            {duplicatedFromRef 
              ? `تم نسخ أطراف القيد من (${duplicatedFromRef}) - يرجى تعديل الأرقام والبيان ثم الحفظ` 
              : 'إدخال العمليات المالية يدوياً أو بمساعدة الذكاء الاصطناعي'}
          </p>
        </div>
        <div className="flex items-center gap-2">
            {!editingId && (
              <button
                type="button"
                onClick={handleOpenTemplateModal}
                className="flex items-center gap-2 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-4 py-2 rounded-lg font-medium transition-colors border border-emerald-200 shadow-sm"
                title="اختيار قيد سابق ونسخ أطرافه وحساباته لتكراره وتعديل مبالغه"
              >
                <Copy size={18} />
                <span>تكرار من قيد سابق</span>
              </button>
            )}
            <button
                type="button"
                onClick={() => setIsAccountModalOpen(true)}
                className="flex items-center gap-2 text-blue-600 bg-blue-50 hover:bg-blue-100 px-4 py-2 rounded-lg font-medium transition-colors border border-blue-200"
            >
                <BookPlus size={18} />
                <span>حساب جديد</span>
            </button>
        </div>
      </div>

      {/* تنبيه تكرار قيد */}
      {duplicatedFromRef && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 p-4 rounded-xl flex items-center justify-between shadow-sm animate-in fade-in">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-100 text-emerald-700 rounded-lg shrink-0">
              <Copy size={20} />
            </div>
            <div>
              <p className="text-sm font-bold">
                وضع تكرار القيد: تم استنساخ الحسابات والأطراف من القيد ({duplicatedFromRef})
              </p>
              <p className="text-xs text-emerald-600 mt-0.5">
                تاريخ القيد اليوم تم تعيينه تلقائياً، ورقم القيد سيتم إنشاؤه جديداً عند الحفظ. يمكنك تعديل أرقام المدين والدائن والبيان بحرية.
              </p>
            </div>
          </div>
          <button 
            type="button" 
            onClick={() => setDuplicatedFromRef(null)} 
            className="text-emerald-500 hover:text-emerald-700 p-1 rounded-lg"
            title="إخفاء التنبيه"
          >
            <X size={18} />
          </button>
        </div>
      )}

      <AddAccountModal 
        isOpen={isAccountModalOpen} 
        onClose={() => setIsAccountModalOpen(false)} 
        onAccountAdded={() => {}}
      />

      {/* AI Assistant Section */}
      <div className="bg-gradient-to-r from-indigo-50 to-blue-50 p-6 rounded-xl border border-blue-100 shadow-sm">
        <div className="flex items-center gap-2 mb-3 text-indigo-700 font-bold">
            <Wand2 className="w-5 h-5" />
            <h3>المساعد المحاسبي الذكي</h3>
        </div>
        <div className="flex gap-2">
            <input 
                type="text" 
                placeholder="مثال: شراء أثاث مكتبي بقيمة 5000 ريال نقداً..." 
                className="flex-1 border border-blue-200 rounded-lg px-4 py-2 focus:ring-2 focus:ring-indigo-300 outline-none"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
            />
            <button 
                onClick={handleAiAssist}
                disabled={isAiLoading || !aiPrompt}
                className="bg-indigo-600 text-white px-6 py-2 rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors flex items-center gap-2"
            >
                {isAiLoading ? <Loader2 className="animate-spin w-5 h-5" /> : 'تحليل'}
            </button>
        </div>
        <p className="text-xs text-indigo-400 mt-2">
            اكتب وصف العملية وسيقوم المساعد بتوجيه الحسابات تلقائياً (يتطلب مفتاح API).
        </p>
      </div>

      <form onSubmit={handleSubmit} className="bg-white p-6 rounded-xl shadow-sm border border-slate-100">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">تاريخ القيد</label>
            <input
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-blue-500"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">رقم المرجع</label>
            <input
              type="text"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="تلقائي (اختياري)"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-blue-500"
            />
            {errors.reference && <p className="text-red-500 text-xs mt-1">{errors.reference}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1 flex items-center gap-2">
                شرح القيد
                <div className="group relative">
                    <Info size={16} className="text-slate-400 cursor-help" />
                    <div className="absolute bottom-full mb-2 hidden group-hover:block w-64 bg-slate-800 text-white text-xs p-2 rounded shadow-lg z-10 pointer-events-none">
                        يرجى كتابة وصف مهني ودقيق للعملية المالية لضمان وضوح القيود في التقارير (مثال: إثبات سداد فاتورة الكهرباء لشهر يناير).
                    </div>
                </div>
            </label>
            <input
              type="text"
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="وصف العملية المالية"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-blue-500"
            />
            {errors.description && <p className="text-red-500 text-xs mt-1">{errors.description}</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">المرفقات</label>
            <div className="relative">
                <input
                    type="file"
                    multiple
                    onChange={handleFileChange}
                    className="hidden"
                    id="file-upload"
                />
                <label
                    htmlFor="file-upload"
                    className="flex items-center justify-center gap-2 w-full border border-dashed border-slate-300 rounded-lg p-2.5 cursor-pointer hover:bg-slate-50 transition-colors text-slate-500"
                >
                    <Upload size={18} />
                    <span className="text-sm">رفع ملفات</span>
                </label>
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
          </div>
        </div>

        <div className="space-y-3 mb-6">
          <div className="hidden lg:grid lg:grid-cols-[2.4fr_2.2fr_1.4fr_1.1fr_1.1fr_40px] gap-2 text-sm font-medium text-slate-500 px-3">
            <div>اسم الحساب</div>
            <div>بيان الطرف</div>
            <div className="text-center">مركز التكلفة</div>
            <div className="text-center">مدين</div>
            <div className="text-center">دائن</div>
            <div></div>
          </div>
          
          {lines.map((line, index) => {
            const selectedAccount = accounts.find(a => a.id === line.account_id);
            const partyRule = detectAccountPartyRule(selectedAccount, getSystemAccount);
            const effectivePartyType = partyRule?.partyType || line.party_type || null;

            return (
              <div key={index} className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2.5">
                <div className="grid grid-cols-1 lg:grid-cols-[2.4fr_2.2fr_1.4fr_1.1fr_1.1fr_40px] gap-2 items-center">
                  <div>
                    <SearchableSelect
                      options={sortedAccounts
                        .filter(acc => !acc.is_group)
                        .map(acc => ({ id: acc.id, name: acc.name, code: acc.code }))}
                      value={line.account_id || ''}
                      onChange={(val) => handleLineChange(index, 'account_id' as any, val)}
                      placeholder="اختر الحساب..."
                      className="w-full"
                    />
                    {isDuplicateOnSameSide(index) && (
                      <p className="text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded text-[11px] font-medium mt-1 flex items-center gap-1 inline-flex animate-in fade-in" title="تنبيه إرشادي: هذا الحساب تم إدراجه في سطر آخر بنفس الاتجاه (مدين/دائن). يمكنك الاستمرار إذا كان لمركز تكلفة مختلف أو لبيان/طرف مختلف.">
                        <AlertTriangle size={12} className="text-amber-600 shrink-0" />
                        <span>تنبيه: حساب مكرر بنفس الجانب</span>
                      </p>
                    )}
                    {errors[`lines.${index}.account_id`] && <p className="text-red-500 text-xs mt-1">{errors[`lines.${index}.account_id`]}</p>}
                  </div>
                  <div>
                    <input
                      type="text"
                      value={line.description || ''}
                      onChange={(e) => handleLineChange(index, 'description' as any, e.target.value)}
                      placeholder="بيان هذا الطرف (يرث من شرح القيد إذا تُرك فارغاً)"
                      className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-2 focus:outline-none focus:border-blue-500 text-xs text-slate-700"
                    />
                  </div>
                  <div>
                    <select
                      value={line.cost_center_id || ''}
                      onChange={(e) => handleLineChange(index, 'cost_center_id' as any, e.target.value)}
                      className="w-full bg-white border border-slate-200 rounded-lg px-2 py-2 focus:outline-none focus:border-blue-500 text-xs text-slate-600"
                    >
                      <option value="">-- بلا مركز --</option>
                      {costCenters.map(cc => (
                        <option key={cc.id} value={cc.id}>{cc.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={line.debit}
                      onChange={(e) => handleLineChange(index, 'debit' as any, e.target.value)}
                      onFocus={(e) => e.target.select()}
                      className="w-full text-center bg-white border border-slate-200 rounded-lg px-2 py-2 focus:outline-none focus:border-blue-500 text-sm font-bold text-slate-700"
                    />
                  </div>
                  <div>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={line.credit}
                      onChange={(e) => handleLineChange(index, 'credit' as any, e.target.value)}
                      onFocus={(e) => e.target.select()}
                      className="w-full text-center bg-white border border-slate-200 rounded-lg px-2 py-2 focus:outline-none focus:border-blue-500 text-sm font-bold text-slate-700"
                    />
                  </div>
                  <div className="text-center">
                    {lines.length > 2 && (
                      <button type="button" onClick={() => removeLine(index)} className="text-red-400 hover:text-red-600 p-1">
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                </div>

                {partyRule && effectivePartyType && (
                  <div className="bg-white border border-blue-200/80 rounded-xl p-2.5 animate-in fade-in">
                    {effectivePartyType === 'supplier' && (
                      <SupplierSearchSelect
                        value={line.party_id || ''}
                        onChange={(suppId) => {
                          const updated = [...lines];
                          updated[index] = { ...updated[index], party_type: 'supplier', party_id: suppId || null };
                          setLines(updated);
                          if (suppId && errors[`lines.${index}.party_id`]) {
                            setErrors((prev: Record<string, string>) => {
                              const next = { ...prev };
                              delete next[`lines.${index}.party_id`];
                              return next;
                            });
                          }
                        }}
                        suppliers={suppliers}
                        label={partyRule.label}
                        required={partyRule.required}
                        placeholder="ابحث عن المورد بالاسم أو الكود أو الهاتف ليُرحل القيد لحسابه مباشرة..."
                        theme="blue"
                        showBalance={true}
                        showQuickAdd={false}
                        showQuickEdit={false}
                        showStatementButton={true}
                      />
                    )}

                    {effectivePartyType === 'customer' && (
                      <div>
                        <label className="block text-xs font-black text-slate-700 mb-1">
                          {partyRule.label} {partyRule.required && <span className="text-red-500">*</span>}
                        </label>
                        <SearchableSelect
                          options={customers.map(c => ({ id: c.id, name: c.name, code: (c as any).code || c.phone || undefined }))}
                          value={line.party_id || ''}
                          onChange={(custId) => {
                            const updated = [...lines];
                            updated[index] = { ...updated[index], party_type: 'customer', party_id: custId || null };
                            setLines(updated);
                            if (custId && errors[`lines.${index}.party_id`]) {
                              setErrors((prev: Record<string, string>) => {
                                const next = { ...prev };
                                delete next[`lines.${index}.party_id`];
                                return next;
                              });
                            }
                          }}
                          placeholder="ابحث واختر العميل لربط السطر بكشف حسابه..."
                          className="w-full"
                        />
                      </div>
                    )}

                    {effectivePartyType === 'employee' && (
                      <div>
                        <EmployeeSearchSelect
                          value={line.party_id || ''}
                          onChange={(empId) => {
                            const updated = [...lines];
                            updated[index] = { ...updated[index], party_type: 'employee', party_id: empId || null };
                            setLines(updated);
                            if (empId && errors[`lines.${index}.party_id`]) {
                              setErrors((prev: Record<string, string>) => {
                                const next = { ...prev };
                                delete next[`lines.${index}.party_id`];
                                return next;
                              });
                            }
                          }}
                          employees={employees as any}
                          label={partyRule.label}
                          required={partyRule.required}
                          showSalaryBadge={false}
                          showAdvancesBadge={true}
                          theme="indigo"
                        />
                        {partyRule.hint && (
                          <p className="text-[11px] text-slate-500 mt-1">{partyRule.hint}</p>
                        )}
                      </div>
                    )}

                    {effectivePartyType === 'asset' && (
                      <div>
                        <label className="block text-xs font-black text-slate-700 mb-1">{partyRule.label}</label>
                        <SearchableSelect
                          options={assets.map(a => ({ id: a.id, name: a.name, code: (a as any).asset_tag || (a as any).serial_number || undefined }))}
                          value={line.party_id || ''}
                          onChange={(assetId) => {
                            const updated = [...lines];
                            updated[index] = { ...updated[index], party_type: 'asset', party_id: assetId || null };
                            setLines(updated);
                          }}
                          placeholder="اختر الأصل الثابت (اختياري للتسويات الرأسمالية)..."
                          className="w-full"
                        />
                        {partyRule.hint && (
                          <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1 mt-1.5 flex items-center gap-1.5">
                            <AlertTriangle size={13} className="shrink-0 text-amber-600" />
                            <span>{partyRule.hint}</span>
                          </p>
                        )}
                      </div>
                    )}

                    {errors[`lines.${index}.party_id`] && (
                      <p className="text-red-600 text-xs font-bold mt-1">{errors[`lines.${index}.party_id`]}</p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex justify-between items-center mb-6 px-2">
          <button
            type="button"
            onClick={addLine}
            className="flex items-center gap-2 text-blue-600 hover:text-blue-800 text-sm font-medium"
          >
            <Plus size={16} /> إضافة طرف
          </button>
          
          <div className="flex gap-8 text-sm font-bold">
            <div className={`flex flex-col items-end ${Math.abs(totals.debit - totals.credit) > 0.01 ? 'text-red-500' : 'text-slate-700'}`}>
                <span className="text-xs text-slate-400">إجمالي المدين</span>
                <span>{totals.debit.toLocaleString()}</span>
            </div>
            <div className={`flex flex-col items-end ${Math.abs(totals.debit - totals.credit) > 0.01 ? 'text-red-500' : 'text-slate-700'}`}>
                <span className="text-xs text-slate-400">إجمالي الدائن</span>
                <span>{totals.credit.toLocaleString()}</span>
            </div>
            <div className={`flex flex-col items-end ${Math.abs(totals.debit - totals.credit) > 0.01 ? 'text-red-600' : 'text-emerald-600'}`}>
                <span className="text-xs text-slate-400">الفرق</span>
                <span>{Math.abs(totals.debit - totals.credit).toLocaleString()}</span>
            </div>
          </div>
        </div>

        {/* Display general line errors (e.g., balance, min length) */}
        {errors.lines && typeof errors.lines === 'string' && (
            <div className="text-center text-red-600 font-bold bg-red-50 p-3 rounded-lg border border-red-200">
                {errors.lines}
            </div>
        )}
        <div className="pt-4 border-t border-slate-100 flex justify-end">
          <button
            type="submit"
            disabled={!isBalanced || isSubmitting}
            className="bg-blue-600 text-white px-8 py-3 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 font-bold shadow-lg shadow-blue-200"
          >
            {isSubmitting ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
            حفظ وترحيل القيد
          </button>
        </div>
      </form>

      {/* نافذة اختيار قيد سابق لتكراره */}
      {isTemplateModalOpen && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 max-h-[85vh] flex flex-col animate-in fade-in zoom-in-95">
            <div className="flex justify-between items-center pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2 text-emerald-700 font-bold text-lg">
                <Copy size={22} />
                <h3>اختيار قيد سابق لتكراره</h3>
              </div>
              <button 
                type="button"
                onClick={() => setIsTemplateModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
              >
                <X size={20} />
              </button>
            </div>

            <div className="my-4">
              <div className="relative">
                <input
                  type="text"
                  placeholder="ابحث برقم القيد (مثال: MAN-386945) أو نص البيان..."
                  value={templateSearchTerm}
                  onChange={(e) => {
                    setTemplateSearchTerm(e.target.value);
                    fetchRecentEntries(e.target.value);
                  }}
                  className="w-full pr-10 pl-4 py-2.5 border border-slate-300 rounded-xl focus:outline-none focus:border-emerald-500 text-sm"
                  autoFocus
                />
                <Search className="absolute right-3 top-3 text-slate-400" size={18} />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 pr-1 divide-y divide-slate-100 min-h-[200px]">
              {loadingRecent ? (
                <div className="py-12 text-center text-slate-400">
                  <Loader2 className="animate-spin mx-auto text-emerald-600 mb-2" size={28} />
                  <span>جارٍ جلب القيود السابقة...</span>
                </div>
              ) : recentEntries.length === 0 ? (
                <div className="py-12 text-center text-slate-400 text-sm">
                  لم يتم العثور على قيود مطابقة.
                </div>
              ) : (
                recentEntries.map((ent: Record<string, any>) => {
                  const total = (ent.journal_lines || []).reduce((sum: number, l: Record<string, any>) => sum + (Number(l.debit) || 0), 0);
                  const linesCount = ent.journal_lines?.length || 0;
                  return (
                    <div 
                      key={ent.id}
                      onClick={() => handleSelectTemplate(ent)}
                      className="p-3.5 hover:bg-emerald-50/60 rounded-xl cursor-pointer transition-colors border border-transparent hover:border-emerald-200 flex justify-between items-center group pt-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-slate-800 text-sm group-hover:text-emerald-700">
                            {ent.reference || 'بدون رقم'}
                          </span>
                          <span className="text-xs text-slate-400">
                            {ent.transaction_date}
                          </span>
                          <span className="text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full font-medium">
                            {linesCount} أطراف
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 max-w-md truncate">
                          {ent.description || 'بدون بيان'}
                        </p>
                      </div>
                      <div className="text-left">
                        <span className="font-mono font-bold text-emerald-600 text-sm block" dir="ltr">
                          {total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                        <span className="text-[11px] text-emerald-700 font-bold bg-emerald-100/70 px-2 py-0.5 rounded-md inline-block mt-1 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                          نسخ واستخدام
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setIsTemplateModalOpen(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg font-medium"
              >
                إلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default JournalEntryForm;
