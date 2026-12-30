import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../../supabaseClient';
import { logger } from '../../utils/logger';
import { useAccounting } from '../../context/AccountingContext';
import { useToast } from '../../context/ToastContext';
import { getActiveOrgIdSync, resolveActiveOrgId } from '../../services/tenantContext';
import PaginationBar from '../../components/PaginationBar';
import { Wallet, Calendar, Download, Printer, Loader2, Filter, ArrowUpCircle, ArrowDownCircle, AlertTriangle, Search } from 'lucide-react';
import ReportHeader from '../../components/ReportHeader';
import * as XLSX from 'xlsx';

type Transaction = {
  id: string;
  date: string;
  description: string;
  reference: string;
  accountName: string;
  debit: number; // In
  credit: number; // Out
  balance: number;
};

type ServerCashFlowPayload = {
  opening_balance?: number;
  total_in?: number;
  total_out?: number;
  closing_balance?: number;
  unfiltered_count?: number;
  total_count?: number;
  page?: number;
  rows: Array<{
    id: string;
    date?: string;
    reference?: string;
    account_id?: string;
    account_name?: string;
    description?: string;
    debit?: number;
    credit?: number;
    balance?: number;
  }>;
};

type AppliedCashFlowFilters = {
  selectedAccount: string;
  accountIds: string[];
  startDate: string;
  endDate: string;
  runId: number;
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CHUNK_SIZE = 1000;
const FALLBACK_CONCURRENCY = 4;
const EXPORT_PAGE_SIZE = 5000;

const isServerRpcResponse = (data: unknown): data is ServerCashFlowPayload =>
  Boolean(
    data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Array.isArray((data as ServerCashFlowPayload).rows)
  );

const isMissingRpcError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: string; message?: string; details?: string; hint?: string };
  const code = String(err.code || '').toUpperCase();
  const text = `${err.message || ''} ${err.details || ''} ${err.hint || ''}`.toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    text.includes('could not find the function') ||
    text.includes('does not exist')
  );
};

const compareIsoDateAsc = (aDate: string, bDate: string): number => {
  if (aDate === bDate) return 0;
  return aDate < bDate ? -1 : 1;
};

export default function CashFlowReport() {
  const { accounts, currentUser, currentSelectedOrgId, selectedFiscalYear, fiscalYearRange } = useAccounting();
  const { showToast } = useToast();
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [startDate, setStartDate] = useState(fiscalYearRange.startDate);
  const [endDate, setEndDate] = useState(`${selectedFiscalYear}-12-31`);
  const [selectedAccount, setSelectedAccount] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [openingBalance, setOpeningBalance] = useState<number>(0);
  const [dataMode, setDataMode] = useState<'server' | 'client'>('client');
  const [serverTotals, setServerTotals] = useState({
    totalIn: 0,
    totalOut: 0,
    closingBalance: 0,
    totalCount: 0,
    unfilteredCount: 0,
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [appliedFilters, setAppliedFilters] = useState<AppliedCashFlowFilters | null>(null);
  const hasSearched = appliedFilters !== null;

  const serverRpcAvailableRef = useRef<boolean | null>(null);
  const requestSeqRef = useRef(0);
  const serverPageCacheRef = useRef<Map<string, ServerCashFlowPayload>>(new Map());
  const clientFilterCacheKeyRef = useRef<string>('');
  const resolvedOrgIdRef = useRef<string>('');

  // مزامنة التواريخ تلقائياً عند تغيير السنة المالية المختارة من شريط النظام
  useEffect(() => {
    if (selectedFiscalYear) {
      setStartDate(`${selectedFiscalYear}-01-01`);
      setEndDate(`${selectedFiscalYear}-12-31`);
      setPage(1);
      setAppliedFilters(null);
      setTransactions([]);
      setOpeningBalance(0);
      setServerTotals({ totalIn: 0, totalOut: 0, closingBalance: 0, totalCount: 0, unfilteredCount: 0 });
    }
  }, [selectedFiscalYear]);

  // تقليل طلبات البحث السريع عند الكتابة المتتابعة
  useEffect(() => {
    const trimmed = searchTerm.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);

  // 🛡️ فحص نطاق الخزن المخصصة للمستخدم (Enterprise Treasury Scope Restrictions)
  const isPrivileged = useMemo(() => {
    const role = currentUser?.role;
    return role === 'super_admin' || role === 'admin' || role === 'owner' || role === 'manager';
  }, [currentUser?.role]);

  const allowedTreasuries = useMemo(() => {
    const ids = currentUser?.allowed_treasury_ids || (currentUser as any)?.allowedTreasuryIds;
    return Array.isArray(ids) ? ids.map(String) : [];
  }, [currentUser]);

  const isRestrictedToSpecificTreasury = !isPrivileged && allowedTreasuries.length > 0;

  const cashAccounts = useMemo(() => {
    const allCash = (accounts || []).filter(acc =>
      !(acc.isGroup || acc.is_group) &&
      (String(acc.type).toLowerCase() === 'asset') &&
      (acc.code?.startsWith('123') || acc.name?.includes('صندوق') || acc.name?.includes('بنك') || acc.name?.includes('نقد') || acc.name?.includes('خزينة') || acc.name?.includes('خزينه'))
    );

    if (isRestrictedToSpecificTreasury) {
      return allCash.filter(acc => allowedTreasuries.includes(acc.id) || allowedTreasuries.includes(acc.code));
    }

    return allCash;
  }, [accounts, isRestrictedToSpecificTreasury, allowedTreasuries]);

  const accountNameMap = useMemo(
    () => new Map((accounts || []).map(a => [a.id, a.name])),
    [accounts]
  );
  const accountNameMapRef = useRef(accountNameMap);
  accountNameMapRef.current = accountNameMap;

  const cashAccountsRef = useRef(cashAccounts);
  cashAccountsRef.current = cashAccounts;

  // التثبيت التلقائي للخزينة المصرح بها للمستخدم المقيد
  useEffect(() => {
    if (isRestrictedToSpecificTreasury && cashAccounts.length > 0) {
      if (selectedAccount === 'all' || !cashAccounts.some(a => a.id === selectedAccount)) {
        setSelectedAccount(cashAccounts[0].id);
      }
    }
  }, [isRestrictedToSpecificTreasury, cashAccounts, selectedAccount]);

  const userRole = currentUser?.role;
  const userOrgFromProfile = currentUser?.organization_id;
  const userOrgFromMeta = (currentUser as any)?.user_metadata?.org_id;
  const accountsCount = accounts?.length || 0;

  const resolveOrgIdFast = useCallback(async () => {
    let userOrgId: string | undefined | null =
      getActiveOrgIdSync(currentSelectedOrgId) ||
      userOrgFromProfile ||
      userOrgFromMeta;

    if (!userOrgId) {
      userOrgId = await resolveActiveOrgId(currentSelectedOrgId);
    }
    if (userOrgId) {
      resolvedOrgIdRef.current = userOrgId;
    }
    return userOrgId;
  }, [currentSelectedOrgId, userOrgFromProfile, userOrgFromMeta]);

  const getTargetAccountIds = useCallback(() => {
    return selectedAccount === 'all'
      ? cashAccountsRef.current.map(a => a.id)
      : [selectedAccount];
  }, [selectedAccount]);

  const applyServerPayload = useCallback((payload: ServerCashFlowPayload, requestedPage: number) => {
    const mappedRows: Transaction[] = (payload.rows || []).map((row) => ({
      id: String(row.id),
      date: String(row.date || '').split('T')[0],
      reference: String(row.reference || ''),
      accountName: String(row.account_name || (row.account_id ? accountNameMapRef.current.get(row.account_id) : '') || 'حساب نقدية'),
      description: String(row.description || ''),
      debit: Number(row.debit) || 0,
      credit: Number(row.credit) || 0,
      balance: Number(row.balance) || 0,
    }));

    const openBal = Number(payload.opening_balance) || 0;
    const totalIn = Number(payload.total_in) || 0;
    const totalOut = Number(payload.total_out) || 0;
    const closingBalance =
      payload.closing_balance !== undefined && payload.closing_balance !== null
        ? Number(payload.closing_balance) || 0
        : openBal + totalIn - totalOut;
    const totalCount = Number(payload.total_count) || 0;
    const unfilteredCount = Number(payload.unfiltered_count ?? totalCount) || 0;

    setDataMode('server');
    setOpeningBalance(openBal);
    setTransactions(mappedRows);
    setServerTotals({
      totalIn,
      totalOut,
      closingBalance,
      totalCount,
      unfilteredCount,
    });

    if (typeof payload.page === 'number' && payload.page >= 1 && payload.page !== requestedPage) {
      setPage(payload.page);
    }
  }, []);

  const fetchCashFlow = useCallback(
    async (options?: {
      forceRefresh?: boolean;
      targetPage?: number;
      targetPageSize?: number;
      searchOverride?: string;
      filtersOverride?: AppliedCashFlowFilters;
    }) => {
      const effectiveFilters = options?.filtersOverride ?? appliedFilters;
      if (!effectiveFilters) return;

      const targetPage = options?.targetPage ?? page;
      const targetPageSize = options?.targetPageSize ?? pageSize;
      const activeSearch = (options?.searchOverride ?? debouncedSearch).trim();
      const { accountIds, startDate: filterStartDate, endDate: filterEndDate, selectedAccount: filterSelectedAccount } = effectiveFilters;

      if (userRole === 'demo') {
        const demoList = [
          { id: 'd1', date: new Date().toISOString().split('T')[0], reference: 'OP-DEMO', description: 'رصيد افتتاحي', accountName: 'الصندوق الرئيسي', debit: 15000, credit: 0, balance: 15000 },
          { id: 'd2', date: new Date().toISOString().split('T')[0], reference: 'INV-DEMO-1', description: 'تحصيل فاتورة مبيعات', accountName: 'الصندوق الرئيسي', debit: 5000, credit: 0, balance: 20000 },
          { id: 'd3', date: new Date().toISOString().split('T')[0], reference: 'EXP-DEMO-1', description: 'مصروفات تشغيلية', accountName: 'الصندوق الرئيسي', debit: 0, credit: 1200, balance: 18800 },
        ];
        setDataMode('client');
        setOpeningBalance(0);
        setTransactions(demoList);
        setPage(1);
        return;
      }

      if (accountIds.length === 0) {
        if (filterSelectedAccount === 'all' && cashAccountsRef.current.length === 0 && accountsCount > 0) {
          setErrorMsg('لم يتم العثور على حسابات نقدية في دليل الحسابات.');
        }
        setTransactions([]);
        setOpeningBalance(0);
        setServerTotals({ totalIn: 0, totalOut: 0, closingBalance: 0, totalCount: 0, unfilteredCount: 0 });
        setPage(1);
        return;
      }

      if ((filterStartDate && !ISO_DATE_RE.test(filterStartDate)) || (filterEndDate && !ISO_DATE_RE.test(filterEndDate))) {
        setErrorMsg('يرجى إدخال تاريخ بداية ونهاية بصيغة صحيحة.');
        return;
      }

      if (filterStartDate && filterEndDate && filterStartDate > filterEndDate) {
        setErrorMsg('تاريخ البداية يجب أن يكون قبل أو مساوياً لتاريخ النهاية.');
        return;
      }

      const requestSeq = ++requestSeqRef.current;
      setErrorMsg(null);

      if (options?.forceRefresh) {
        serverPageCacheRef.current.clear();
        clientFilterCacheKeyRef.current = '';
      }

      const orgCacheKey = getActiveOrgIdSync(currentSelectedOrgId) || userOrgFromProfile || userOrgFromMeta || resolvedOrgIdRef.current || '';
      const filterKey = `${orgCacheKey}|${accountIds.join(',')}|${filterStartDate}|${filterEndDate}`;

      // في وضع المتصفح الاحتياطي، التنقل بين الصفحات أو البحث لا يتطلب إعادة جلب من الخادم
      if (
        !options?.forceRefresh &&
        serverRpcAvailableRef.current === false &&
        clientFilterCacheKeyRef.current === filterKey
      ) {
        return;
      }

      const pageCacheKey = `${filterKey}|${activeSearch}|${targetPage}|${targetPageSize}`;
      if (!options?.forceRefresh && serverRpcAvailableRef.current === true) {
        const cachedPage = serverPageCacheRef.current.get(pageCacheKey);
        if (cachedPage) {
          applyServerPayload(cachedPage, targetPage);
          return;
        }
      }

      setLoading(true);

      try {
        const userOrgId = await resolveOrgIdFast();
        if (requestSeq !== requestSeqRef.current) return;

        // 🚀 المسار السريع: التصفح والحساب على الخادم في طلب واحد (صفحة واحدة فقط + الإجماليات)
        if (serverRpcAvailableRef.current !== false) {
          try {
            const { data: rpcData, error: rpcErr } = await supabase.rpc('get_cash_flow_report_page_rpc', {
              p_org_id: userOrgId || null,
              p_account_ids: accountIds,
              p_start_date: filterStartDate || null,
              p_end_date: filterEndDate || null,
              p_search: activeSearch || null,
              p_page: targetPage,
              p_page_size: targetPageSize,
            });

            if (requestSeq !== requestSeqRef.current) return;

            if (!rpcErr && isServerRpcResponse(rpcData)) {
              serverRpcAvailableRef.current = true;
              const resolvedKey = `${userOrgId || ''}|${accountIds.join(',')}|${filterStartDate}|${filterEndDate}|${activeSearch}|${targetPage}|${targetPageSize}`;
              serverPageCacheRef.current.set(resolvedKey, rpcData);
              applyServerPayload(rpcData, targetPage);
              return;
            }

            if (rpcErr && isMissingRpcError(rpcErr)) {
              serverRpcAvailableRef.current = false;
            } else if (!rpcErr && rpcData !== undefined && !isServerRpcResponse(rpcData)) {
              serverRpcAvailableRef.current = false;
            }
          } catch (rpcEx) {
            logger.warn('[CashFlowReport] Server pagination RPC unavailable, falling back to parallel chunks:', rpcEx);
          }
        }

        // 🛡️ المسار الاحتياطي المتوازي (في حال لم تُطبق دالة الترقيم السريع بعد)
        const buildChunkQuery = (fromIdx: number, toIdx: number, withCount: boolean) => {
          let query = supabase
            .from('journal_lines')
            .select(
              'id, debit, credit, description, account_id, journal_entries!inner(id, transaction_date, reference, description)',
              withCount ? { count: 'exact' } : undefined
            )
            .in('account_id', accountIds)
            .eq('journal_entries.status', 'posted')
            .lte('journal_entries.transaction_date', filterEndDate);

          if (filterStartDate) {
            query = query.gte('journal_entries.transaction_date', filterStartDate);
          }
          if (userOrgId) {
            query = query.eq('journal_entries.organization_id', userOrgId);
          }

          return query
            .order('transaction_date', { foreignTable: 'journal_entries', ascending: true })
            .order('id', { ascending: true })
            .range(fromIdx, toIdx);
        };

        const openBalPromise = userOrgId
          ? Promise.resolve(
              supabase.rpc('get_account_opening_balance_rpc', {
                p_account_ids: accountIds,
                p_start_date: filterStartDate || '1970-01-01',
                p_org_id: userOrgId,
              })
            ).catch((rpcEx) => {
              logger.warn('[CashFlowReport] Opening balance RPC fallback:', rpcEx);
              return { data: null, error: rpcEx };
            })
          : Promise.resolve({ data: null, error: null });

        const firstChunkPromise = buildChunkQuery(0, CHUNK_SIZE - 1, true);

        const [openBalRes, firstChunkRes] = await Promise.all([openBalPromise, firstChunkPromise]);
        if (requestSeq !== requestSeqRef.current) return;

        let openBal = 0;
        let rpcSucceeded = false;
        if (!openBalRes.error && openBalRes.data !== null && openBalRes.data !== undefined && typeof openBalRes.data !== 'object') {
          openBal = Number(openBalRes.data) || 0;
          rpcSucceeded = true;
        }

        if (firstChunkRes.error) throw firstChunkRes.error;
        const firstChunk = firstChunkRes.data || [];
        let allLines: Record<string, any>[] = [...firstChunk];

        const totalExactCount = typeof firstChunkRes.count === 'number' ? firstChunkRes.count : null;

        if (firstChunk.length === CHUNK_SIZE) {
          if (rpcSucceeded && totalExactCount !== null && totalExactCount > CHUNK_SIZE) {
            const ranges: Array<[number, number]> = [];
            for (let offset = CHUNK_SIZE; offset < totalExactCount; offset += CHUNK_SIZE) {
              ranges.push([offset, offset + CHUNK_SIZE - 1]);
            }
            for (let i = 0; i < ranges.length; i += FALLBACK_CONCURRENCY) {
              const batch = ranges.slice(i, i + FALLBACK_CONCURRENCY);
              const batchResults = await Promise.all(
                batch.map(([fromIdx, toIdx]) => buildChunkQuery(fromIdx, toIdx, false))
              );
              if (requestSeq !== requestSeqRef.current) return;
              for (const res of batchResults) {
                if (res.error) throw res.error;
                if (res.data && res.data.length > 0) {
                  allLines = allLines.concat(res.data);
                }
              }
            }
          } else {
            let from = CHUNK_SIZE;
            while (true) {
              const { data: chunk, error: chunkErr } = await buildChunkQuery(from, from + CHUNK_SIZE - 1, false);
              if (requestSeq !== requestSeqRef.current) return;
              if (chunkErr) throw chunkErr;
              if (!chunk || chunk.length === 0) break;
              allLines = allLines.concat(chunk);
              if (chunk.length < CHUNK_SIZE) break;
              from += CHUNK_SIZE;
            }
          }
        }

        // إذا فشل RPC الرصيد الافتتاحي نحتاج لجلب ما قبل filterStartDate أيضاً
        if (!rpcSucceeded && filterStartDate) {
          let preFrom = 0;
          while (true) {
            let preQuery = supabase
              .from('journal_lines')
              .select('debit, credit, journal_entries!inner(transaction_date, status, organization_id)')
              .in('account_id', accountIds)
              .eq('journal_entries.status', 'posted')
              .lt('journal_entries.transaction_date', filterStartDate);
            if (userOrgId) {
              preQuery = preQuery.eq('journal_entries.organization_id', userOrgId);
            }
            const { data: preChunk, error: preErr } = await preQuery.range(preFrom, preFrom + CHUNK_SIZE - 1);
            if (requestSeq !== requestSeqRef.current) return;
            if (preErr) throw preErr;
            if (!preChunk || preChunk.length === 0) break;
            preChunk.forEach((line: Record<string, any>) => {
              openBal += (Number(line.debit) || 0) - (Number(line.credit) || 0);
            });
            if (preChunk.length < CHUNK_SIZE) break;
            preFrom += CHUNK_SIZE;
          }
        }

        const periodTransactions: Transaction[] = [];
        const names = accountNameMapRef.current;

        allLines.forEach((line: Record<string, any>) => {
          const rawJe = line.journal_entries || line.journal_entry;
          const je = Array.isArray(rawJe) ? rawJe[0] : rawJe;
          if (!je) return;

          const entryDate = (je.transaction_date || '').split('T')[0];
          const debit = Number(line.debit) || 0;
          const credit = Number(line.credit) || 0;

          if ((!filterStartDate || entryDate >= filterStartDate) && (!filterEndDate || entryDate <= filterEndDate)) {
            periodTransactions.push({
              id: line.id,
              date: entryDate,
              reference: je.reference || '',
              description: line.description || je.description || '',
              accountName: names.get(line.account_id) || 'حساب نقدية',
              debit,
              credit,
              balance: 0,
            });
          }
        });

        // فرز زمني تصاعدي سريع بدون إنشاء كائنات Date متكررة
        periodTransactions.sort((a, b) => {
          const dateDiff = compareIsoDateAsc(a.date, b.date);
          if (dateDiff !== 0) return dateDiff;
          const refA = a.reference || '';
          const refB = b.reference || '';
          if (refA !== refB) return refA < refB ? -1 : 1;
          const idA = String(a.id);
          const idB = String(b.id);
          return idA === idB ? 0 : idA < idB ? -1 : 1;
        });

        let runningBalance = openBal;
        const finalTransactions = periodTransactions.map((t) => {
          runningBalance += t.debit - t.credit;
          return { ...t, balance: runningBalance };
        });

        clientFilterCacheKeyRef.current = `${userOrgId || ''}|${accountIds.join(',')}|${filterStartDate}|${filterEndDate}`;
        setDataMode('client');
        setOpeningBalance(openBal);
        setTransactions(finalTransactions);
      } catch (err: unknown) {
        if (requestSeq !== requestSeqRef.current) return;
        const error = err as Error;
        logger.error('Error fetching cash flow report:', error);
        setErrorMsg('فشل جلب بيانات حركة الصندوق: ' + (error?.message || 'خطأ غير معروف'));
      } finally {
        if (requestSeq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [
      appliedFilters,
      page,
      pageSize,
      debouncedSearch,
      userRole,
      accountsCount,
      currentSelectedOrgId,
      userOrgFromProfile,
      userOrgFromMeta,
      applyServerPayload,
      resolveOrgIdFast,
    ]
  );

  // الجلب لا يتم عند الفتح، بل فقط بعد الضغط على «عرض التقرير» (وعند التنقل بين الصفحات أو البحث داخل نفس الفلاتر المعتمدة)
  useEffect(() => {
    if (!appliedFilters) return;
    fetchCashFlow();
  }, [fetchCashFlow]);

  const handleRunReport = useCallback(
    (searchOverride?: string) => {
      const nextAccountIds = getTargetAccountIds();
      if (nextAccountIds.length === 0 && userRole !== 'demo') {
        setErrorMsg('لم يتم العثور على حسابات نقدية في دليل الحسابات.');
        return;
      }
      if ((startDate && !ISO_DATE_RE.test(startDate)) || (endDate && !ISO_DATE_RE.test(endDate))) {
        setErrorMsg('يرجى إدخال تاريخ بداية ونهاية بصيغة صحيحة.');
        return;
      }
      if (startDate && endDate && startDate > endDate) {
        setErrorMsg('تاريخ البداية يجب أن يكون قبل أو مساوياً لتاريخ النهاية.');
        return;
      }

      serverPageCacheRef.current.clear();
      clientFilterCacheKeyRef.current = '';
      const activeSearch = (searchOverride ?? searchTerm).trim();
      setPage(1);
      setDebouncedSearch(activeSearch);
      setAppliedFilters((prev) => ({
        selectedAccount,
        accountIds: nextAccountIds,
        startDate,
        endDate,
        runId: (prev?.runId || 0) + 1,
      }));
    },
    [getTargetAccountIds, userRole, startDate, endDate, searchTerm, selectedAccount]
  );

  const hasPendingFilterChanges = useMemo(() => {
    if (!appliedFilters) return false;
    return (
      appliedFilters.selectedAccount !== selectedAccount ||
      appliedFilters.startDate !== startDate ||
      appliedFilters.endDate !== endDate
    );
  }, [appliedFilters, selectedAccount, startDate, endDate]);

  const filteredTransactions = useMemo(() => {
    if (dataMode === 'server') return transactions;
    const q = searchTerm.trim().toLowerCase();
    if (!q) return transactions;
    return transactions.filter(t =>
      (t.reference || '').toLowerCase().includes(q) ||
      (t.description || '').toLowerCase().includes(q) ||
      (t.accountName || '').toLowerCase().includes(q) ||
      (t.date || '').includes(q)
    );
  }, [dataMode, transactions, searchTerm]);

  const effectiveTotalCount = dataMode === 'server' ? serverTotals.totalCount : filteredTransactions.length;
  const unfilteredPeriodCount = dataMode === 'server' ? serverTotals.unfilteredCount : transactions.length;
  const totalPages = Math.max(1, Math.ceil(effectiveTotalCount / pageSize));
  const safePage = Math.min(page, totalPages);

  const paginatedTransactions = useMemo(() => {
    if (dataMode === 'server') return transactions;
    const startIdx = (safePage - 1) * pageSize;
    return filteredTransactions.slice(startIdx, startIdx + pageSize);
  }, [dataMode, transactions, filteredTransactions, safePage, pageSize]);

  const handleExportExcel = async () => {
    if (!appliedFilters) {
      showToast('يرجى تحديد الفلاتر والضغط على عرض التقرير أولاً.', 'warning');
      return;
    }

    let rowsToExport = filteredTransactions;
    const exportStartDate = appliedFilters.startDate;
    const exportEndDate = appliedFilters.endDate;

    if (dataMode === 'server' && (serverTotals.totalCount > transactions.length || searchTerm.trim() !== debouncedSearch)) {
      const accountIds = appliedFilters.accountIds;
      if (accountIds.length === 0) return;

      setExporting(true);
      try {
        const userOrgId = await resolveOrgIdFast();
        const activeSearch = searchTerm.trim();
        const totalExpected = Math.max(serverTotals.totalCount, transactions.length);
        const totalExportPages = Math.max(1, Math.ceil(totalExpected / EXPORT_PAGE_SIZE));
        const allExportRows: Transaction[] = [];

        for (let p = 1; p <= totalExportPages; p += 3) {
          const batchPages = [p, p + 1, p + 2].filter(num => num <= totalExportPages);
          const batchResults = await Promise.all(
            batchPages.map(pageNum =>
              supabase.rpc('get_cash_flow_report_page_rpc', {
                p_org_id: userOrgId || null,
                p_account_ids: accountIds,
                p_start_date: exportStartDate || null,
                p_end_date: exportEndDate || null,
                p_search: activeSearch || null,
                p_page: pageNum,
                p_page_size: EXPORT_PAGE_SIZE,
              })
            )
          );
          for (const res of batchResults) {
            if (res.error) throw res.error;
            if (isServerRpcResponse(res.data)) {
              for (const r of res.data.rows) {
                allExportRows.push({
                  id: String(r.id),
                  date: String(r.date || '').split('T')[0],
                  reference: String(r.reference || ''),
                  accountName: String(r.account_name || 'حساب نقدية'),
                  description: String(r.description || ''),
                  debit: Number(r.debit) || 0,
                  credit: Number(r.credit) || 0,
                  balance: Number(r.balance) || 0,
                });
              }
            }
          }
        }
        rowsToExport = allExportRows;
      } catch (err) {
        logger.error('Error exporting cash flow report:', err);
        showToast('تعذر تحميل كامل الحركات لتصدير Excel', 'error');
        setExporting(false);
        return;
      } finally {
        setExporting(false);
      }
    }

    const wb = XLSX.utils.book_new();
    const data = [
      ['تقرير حركة الصندوق والبنوك'],
      [`الفترة من: ${exportStartDate} إلى: ${exportEndDate}`],
      [`الرصيد الافتتاحي: ${openingBalance.toLocaleString()}`],
      [''],
      ['التاريخ', 'المرجع', 'الحساب', 'البيان', 'وارد (مدين)', 'صادر (دائن)', 'الرصيد'],
      ...rowsToExport.map(t => [
        t.date,
        t.reference,
        t.accountName,
        t.description,
        t.debit,
        t.credit,
        t.balance
      ]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(data);
    XLSX.utils.book_append_sheet(wb, ws, 'Cash Flow');
    XLSX.writeFile(wb, `CashFlow_${exportStartDate}_${exportEndDate}.xlsx`);
  };

  const clientTotalIn = useMemo(() => transactions.reduce((sum, t) => sum + t.debit, 0), [transactions]);
  const clientTotalOut = useMemo(() => transactions.reduce((sum, t) => sum + t.credit, 0), [transactions]);

  const totalIn = dataMode === 'server' ? serverTotals.totalIn : clientTotalIn;
  const totalOut = dataMode === 'server' ? serverTotals.totalOut : clientTotalOut;
  const closingBalance = dataMode === 'server' ? serverTotals.closingBalance : openingBalance + clientTotalIn - clientTotalOut;

  return (
    <div className="max-w-6xl mx-auto p-6 animate-in fade-in space-y-6 print:p-0">

      {/* Header for Printing */}
      <ReportHeader title="تقرير حركة الصندوق والبنوك" subtitle={`عن الفترة من ${appliedFilters?.startDate || startDate} إلى ${appliedFilters?.endDate || endDate}`} />

      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 no-print">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <Wallet className="text-emerald-600" /> حركة الصندوق والبنوك
          </h1>
          <p className="text-slate-500">مراقبة التدفقات النقدية الواردة والصادرة</p>
          {isRestrictedToSpecificTreasury && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-50 text-amber-800 border border-amber-200 rounded-lg text-xs font-bold mt-2 shadow-2xs">
              <span>🔒 نطاق الخزينة المصرح بها:</span>
              <span className="text-amber-950 font-black">
                {cashAccounts.map(a => a.name).join(' ، ') || 'خزينة مخصصة'}
              </span>
            </div>
          )}
        </div>
        <div className="flex gap-2">
          <button
            onClick={handleExportExcel}
            disabled={exporting || loading || !hasSearched || effectiveTotalCount === 0}
            className="flex items-center gap-2 bg-emerald-600 text-white px-4 py-2 rounded-lg hover:bg-emerald-700 font-bold text-sm shadow-sm disabled:opacity-60"
          >
            {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
            تصدير Excel
          </button>
          <button onClick={() => window.print()} className="flex items-center gap-2 bg-slate-800 text-white px-4 py-2 rounded-lg hover:bg-slate-700 font-bold text-sm shadow-sm">
            <Printer size={16} /> طباعة
          </button>
        </div>
      </div>

      {/* Error Message */}
      {errorMsg && (
        <div className="bg-red-50 border-r-4 border-red-500 p-4 rounded-md shadow-sm flex items-center gap-3">
          <AlertTriangle className="text-red-500" />
          <p className="text-red-700 font-medium">{errorMsg}</p>
        </div>
      )}

      {/* رسالة توجيه قبل الضغط على عرض التقرير */}
      {!hasSearched && !loading && !errorMsg && (
        <div className="bg-slate-50 border-r-4 border-emerald-500 p-5 rounded-md shadow-sm text-center no-print">
          <p className="text-slate-700 font-bold">حدد الحساب والفترة الزمنية ثم اضغط على «عرض التقرير» لعرض حركة الصندوق والبنوك.</p>
        </div>
      )}

      {/* رسالة في حال عدم وجود بيانات */}
      {hasSearched && !loading && unfilteredPeriodCount === 0 && !errorMsg && (
        <div className="bg-blue-50 border-r-4 border-blue-500 p-6 rounded-md shadow-sm text-center">
          <p className="text-blue-800 font-bold">لا توجد حركات نقدية في الفترة المحددة.</p>
        </div>
      )}

      {/* Filters */}
      <div className="bg-white p-4 rounded-xl shadow-sm border border-slate-200 no-print">
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4 items-end">
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-1">الحساب</label>
            <select
              value={selectedAccount}
              onChange={(e) => {
                setSelectedAccount(e.target.value);
                setPage(1);
              }}
              disabled={isRestrictedToSpecificTreasury && cashAccounts.length === 1}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:border-emerald-500 disabled:bg-slate-50 disabled:text-slate-800"
            >
              {!isRestrictedToSpecificTreasury && (
                <option value="all">-- جميع حسابات النقدية --</option>
              )}
              {isRestrictedToSpecificTreasury && cashAccounts.length > 1 && (
                <option value="all">-- كافة الخزن المصرح بها ({cashAccounts.length}) --</option>
              )}
              {cashAccounts.map(acc => (
                <option key={acc.id} value={acc.id}>{acc.code} - {acc.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-1">من تاريخ</label>
            <div className="relative">
              <Calendar className="absolute top-2.5 right-3 text-slate-400" size={16} />
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setPage(1);
                }}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 pr-10 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-1">إلى تاريخ</label>
            <div className="relative">
              <Calendar className="absolute top-2.5 right-3 text-slate-400" size={16} />
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setPage(1);
                }}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 pr-10 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-1">بحث سريع</label>
            <div className="relative">
              <Search className="absolute top-2.5 right-3 text-slate-400" size={16} />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setPage(1);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (!hasSearched) {
                      handleRunReport(searchTerm.trim());
                    } else {
                      const trimmed = searchTerm.trim();
                      setPage(1);
                      setDebouncedSearch(trimmed);
                      if (page === 1 && debouncedSearch === trimmed) {
                        fetchCashFlow({ searchOverride: trimmed, targetPage: 1 });
                      }
                    }
                  }
                }}
                placeholder="مرجع أو بيان..."
                className="w-full border border-slate-300 rounded-lg px-3 py-2 pr-10 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
          <button
            onClick={() => handleRunReport()}
            disabled={loading}
            className="bg-emerald-600 text-white px-6 py-2 rounded-lg hover:bg-emerald-700 font-bold shadow-sm disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {loading ? <Loader2 className="animate-spin" size={18} /> : <Filter size={18} />}
            عرض التقرير
          </button>
        </div>
        {hasPendingFilterChanges && (
          <p className="text-xs font-bold text-amber-700 mt-3">
            تم تعديل الفلاتر — اضغط على «عرض التقرير» لتحديث النتائج.
          </p>
        )}
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200">
          <p className="text-sm font-bold text-slate-500 mb-1">الرصيد الافتتاحي</p>
          <h3 className="text-xl font-black text-slate-700">{openingBalance.toLocaleString()}</h3>
        </div>
        <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200">
          <p className="text-sm font-bold text-slate-500 mb-1 flex items-center gap-1"><ArrowUpCircle size={14} className="text-emerald-500" /> إجمالي الوارد</p>
          <h3 className="text-xl font-black text-emerald-600">{totalIn.toLocaleString()}</h3>
        </div>
        <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-200">
          <p className="text-sm font-bold text-slate-500 mb-1 flex items-center gap-1"><ArrowDownCircle size={14} className="text-red-500" /> إجمالي الصادر</p>
          <h3 className="text-xl font-black text-red-600">{totalOut.toLocaleString()}</h3>
        </div>
        <div className="bg-slate-800 p-5 rounded-xl shadow-sm border border-slate-700">
          <p className="text-sm font-bold text-slate-400 mb-1">رصيد الإغلاق</p>
          <h3 className="text-xl font-black text-white">{closingBalance.toLocaleString()}</h3>
        </div>
      </div>

      {/* Transactions Table */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <table className="w-full text-right text-sm">
          <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
            <tr>
              <th className="p-4">التاريخ</th>
              <th className="p-4">المرجع</th>
              <th className="p-4">الحساب</th>
              <th className="p-4">البيان</th>
              <th className="p-4 text-emerald-700">وارد (مدين)</th>
              <th className="p-4 text-red-700">صادر (دائن)</th>
              <th className="p-4">الرصيد</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {paginatedTransactions.map((t) => (
              <tr key={t.id} className="hover:bg-slate-50 transition-colors">
                <td className="p-4 whitespace-nowrap">{t.date}</td>
                <td className="p-4 font-mono text-xs bg-slate-50 rounded w-fit">{t.reference}</td>
                <td className="p-4 text-slate-600">{t.accountName}</td>
                <td className="p-4 text-slate-800 max-w-xs truncate" title={t.description}>{t.description}</td>
                <td className="p-4 font-bold text-emerald-600">{t.debit > 0 ? t.debit.toLocaleString() : '-'}</td>
                <td className="p-4 font-bold text-red-600">{t.credit > 0 ? t.credit.toLocaleString() : '-'}</td>
                <td className="p-4 font-black text-slate-800 dir-ltr text-left">{t.balance.toLocaleString()}</td>
              </tr>
            ))}
            {paginatedTransactions.length === 0 && !loading && !errorMsg && (
              <tr>
                <td colSpan={7} className="p-8 text-center text-slate-400">
                  {!hasSearched
                    ? 'حدد الفلاتر المطلوبة ثم اضغط «عرض التقرير».'
                    : unfilteredPeriodCount > 0
                      ? 'لا توجد حركات مطابقة للبحث'
                      : 'لا توجد حركات خلال هذه الفترة'}
                </td>
              </tr>
            )}
            {loading && (
              <tr>
                <td colSpan={7} className="p-8 text-center text-slate-500">
                  <div className="flex items-center justify-center gap-2">
                    <Loader2 className="animate-spin text-emerald-600" size={20} />
                    <span>جاري تحميل حركات الصندوق بدقة من الخادم...</span>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {effectiveTotalCount > 0 && (
        <PaginationBar
          currentCount={paginatedTransactions.length}
          totalCount={effectiveTotalCount}
          page={safePage}
          totalPages={totalPages}
          pageSize={pageSize}
          onPageChange={(newPage) => setPage(newPage)}
          onPageSizeChange={(newSize) => {
            setPageSize(newSize);
            setPage(1);
          }}
          pageSizeOptions={[25, 50, 100, 200]}
          itemLabel="حركة"
          loading={loading}
          onInvalidPage={(msg) => showToast(msg, 'warning')}
        />
      )}
    </div>
  );
}
