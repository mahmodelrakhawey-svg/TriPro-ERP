import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { logger } from '../utils/logger';
import { supabase } from '../services/supabaseClient';
import { User, UserRole } from '../types';
import { User as SupabaseUser } from '@supabase/supabase-js';
import { ADMIN_USER_ID, DEMO_USER_ID, DEMO_EMAIL } from '../utils/constants'; // Removed z import
import { sanitizeHtml } from '../utils/securityGuards';
import { LoginSchema, validateData } from '../utils/securityValidation';
import { secureStorage } from '../utils/securityMiddleware';
import { evaluatePermission, POS_FRONTLINE_ROLES } from '../utils/permissionEngine';

interface Profile {
  id: string;
  full_name?: string | null;
  email?: string | null;
  role?: string | null;
  is_active?: boolean | null;
  organization_id?: string | null;
  role_id?: string | null;
  avatar_url?: string | null;
  can_view_dashboard?: boolean | null;
  can_access_mobile?: boolean | null;
  dashboard_view_mode?: 'both' | 'workflow_only' | 'analytics_only' | null;
}

interface RolePermissionJoin {
  permissions: {
    module: string;
    action: string;
  } | null;
}

interface UserPermissionJoin {
  permissions: {
    module: string;
    action: string;
  } | null;
}

interface AuthContextType {
  currentUser: User | null;
  users: User[];
  userRole: string | null;
  userPermissions: Set<string>;
  authInitialized: boolean;
  isLoading: boolean;
  login: (username: string, pin: string) => Promise<{ success: boolean; message?: string }>;
  logout: () => Promise<void>;
  can: (module: string, action: string) => boolean;
  refreshPermissions: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const DEFAULT_AUTH_FALLBACK: AuthContextType = {
  currentUser: null,
  users: [],
  userRole: null,
  userPermissions: new Set(),
  authInitialized: true,
  isLoading: false,
  login: async () => ({ success: false, message: 'No AuthProvider' }),
  logout: async () => {
    if (typeof window !== 'undefined') {
      window.location.hash = '/login';
      window.location.reload();
    }
  },
  can: () => false,
  refreshPermissions: async () => {}
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    return DEFAULT_AUTH_FALLBACK;
  }
  return context;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [userRole, setUserRole] = useState<string | null>(null);
  const [userPermissions, setUserPermissions] = useState<Set<string>>(new Set());
  const [authInitialized, setAuthInitialized] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  // مهدئات وحواجز لمنع الازدواجية اللحظية للاستعلامات
  const inFlightAuthUserId = useRef<string | null>(null);
  const lastAuthProcessTime = useRef<{ [userId: string]: number }>({});

  // دالة لجلب قائمة المستخدمين
  const fetchUsers = useCallback(async () => {
    try {
      const cachedOrg = secureStorage.getItem<string>('tripro_last_valid_org_id') || undefined;
      const targetOrg = currentUser?.organization_id || cachedOrg;
      let query = supabase.from('profiles').select('*');
      if (targetOrg && userRole !== 'super_admin' && userRole !== 'demo') {
        query = query.eq('organization_id', targetOrg);
      }
      const { data: profiles, error } = await query as {
        data: Profile[] | null;
        error: unknown;
      };
      
      if (error) {
        if (process.env.NODE_ENV === 'development') {
          logger.error('Error fetching profiles:', error);
        }
        return;
      }

      if (profiles) {
        const mappedUsers: User[] = profiles.map((p) => ({
          id: p.id,
          name: sanitizeHtml(p.full_name || p.email || (p.id === DEMO_USER_ID ? 'مستخدم ديمو' : `مستخدم (${p.id.slice(0, 8)})`)),
          username: p.email || (p.id === DEMO_USER_ID ? DEMO_EMAIL : `user_${p.id.slice(0, 8)}`),
          role: (p.role || 'viewer') as UserRole,
          is_active: p.is_active ?? true,
          organization_id: p.organization_id || undefined,
          hr_scope: (p as any).hr_scope,
          can_view_dashboard: (p as any).can_view_dashboard,
          can_access_mobile: (p as any).can_access_mobile,
          dashboard_view_mode: (p as any).dashboard_view_mode || 'both',
          allowed_treasury_ids: (p as any).allowed_treasury_ids || undefined
        }));
        
        // إضافة المدير العام الافتراضي للقائمة
        const adminUser: User = {
            id: ADMIN_USER_ID,
            name: 'المدير العام',
            username: 'admin',
            role: 'super_admin',
            is_active: true
        };

        // دمج المدير العام مع المستخدمين من قاعدة البيانات
        const filteredMapped = mappedUsers.filter((u) => u.id !== adminUser.id);
        setUsers([adminUser, ...filteredMapped]);
      }
    } catch (error) {
      if (process.env.NODE_ENV === 'development') {
        logger.error("Error fetching users:", error);
      }
      // Fail silently in production
    }
  }, []);

  // دالة مساعدة لتنظيف كافة بيانات الجلسة والتوكنات المحلية
  const clearSessionData = () => {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) {
          if (
            key.startsWith('sb-') ||
            key.includes('supabase') ||
            key.includes('auth-token') ||
            key.startsWith('tripro_') ||
            key === 'admin_original_org_id' ||
            key.includes('token')
          ) {
            keysToRemove.push(key);
          }
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
    } catch (e) {
      logger.warn('localStorage cleanup error:', e);
    }

    try {
      sessionStorage.clear();
    } catch (e) {}
  };

  // دالة معالجة أخطاء التوكن والجلسة التالفة
  const handleAuthError = useCallback(async (error: unknown) => {
    if (!error) return;

    const errObj = error as { message?: string; status?: number; code?: string };
    // التحقق من أن الخطأ متعلق بتوكن التحديث (Refresh Token) أو خطأ 400 الشهير
    const isTokenError = 
      errObj.message?.includes('Refresh Token Not Found') || 
      errObj.message?.includes('Invalid Refresh Token') ||
      errObj.status === 400 || 
      errObj.code === 'refresh_token_not_found';

    if (isTokenError) {
      if (process.env.NODE_ENV === 'development') {
        logger.warn("TriPro-ERP Safety: اكتشاف جلسة تالفة، يتم تنظيف البيانات وإعادة التوجيه...");
      }

      // 1. مسح شامل لكافة التوكنات والجلسات من الذاكرة المحلية والجلسة
      clearSessionData();

      // 2. محاولة تسجيل الخروج محلياً وعالمياً
      try { await supabase.auth.signOut({ scope: 'local' }); } catch (e) { /* ignore */ }
      try { await supabase.auth.signOut({ scope: 'global' }); } catch (e) { /* ignore */ }

      // 3. إعادة التوجيه لصفحة تسجيل الدخول وإعادة تحميل الصفحة
      window.location.hash = '/login';
      window.location.reload();
    }
  }, []);

  const handleAuthChange = useCallback(async (user: SupabaseUser | null, isSilent = false) => {
    if (!isSilent) {
      setIsLoading(true);
    }
    if (user) {
      const now = Date.now();
      const lastTime = lastAuthProcessTime.current[user.id] || 0;
      // منع استدعاءات المصادقة المكررة المتزامنة خلال 2.5 ثانية
      if (inFlightAuthUserId.current === user.id || (now - lastTime < 2500 && isSilent)) {
        return;
      }
      inFlightAuthUserId.current = user.id;

      try {
        const { data: profile } = await supabase.from('profiles').select('*').eq('id', user.id).maybeSingle() as { data: Profile | null };
        
        const email = (user.email || profile?.email || '').toLowerCase();
        // فرض دور demo للمستخدم المحدد أو admin للمسؤول المعتمد
        const isDemoUser = email === DEMO_EMAIL || user.id === DEMO_USER_ID;
        const isAdminUser = user.id === ADMIN_USER_ID;
        
        // تحديد الدور: الديمو أولاً، ثم المسؤول المعتمد، ثم البروفايل من قاعدة البيانات، ثم البيانات الوصفية، وأخيراً viewer كأقل صلاحية أماناً (Fail-Secure)
        const roleName = isDemoUser 
          ? 'demo' 
          : (isAdminUser 
              ? 'admin' 
              : (profile?.role || user.user_metadata?.role || user.user_metadata?.app_role || 'viewer'));
        const hrScope = (profile as any)?.hr_scope || user.user_metadata?.hr_scope || 'all';
        const isFrontlineRole = POS_FRONTLINE_ROLES.has(String(roleName || '').toLowerCase().trim());
        const canViewDashboard = profile?.can_view_dashboard !== undefined && profile?.can_view_dashboard !== null
          ? Boolean(profile.can_view_dashboard)
          : !isFrontlineRole;
        const canAccessMobile = (profile as any)?.can_access_mobile !== undefined && (profile as any)?.can_access_mobile !== null
          ? Boolean((profile as any)?.can_access_mobile)
          : (roleName === 'van_sales' || roleName === 'admin' || roleName === 'super_admin');
        const dashboardViewMode = ((profile as any)?.dashboard_view_mode || user.user_metadata?.dashboard_view_mode || 'both') as 'both' | 'workflow_only' | 'analytics_only';

        const profileData = profile ? {
          id: user.id,
          name: profile.full_name || user.email || '',
          username: user.email || '',
          role: roleName as UserRole,
          is_active: profile.is_active ?? true,
          organization_id: profile.organization_id || user.user_metadata?.org_id || undefined,
          avatar_url: profile.avatar_url || (user.user_metadata?.avatar_url as string) || undefined,
          hr_scope: hrScope,
          can_view_dashboard: canViewDashboard,
          can_access_mobile: canAccessMobile,
          dashboard_view_mode: dashboardViewMode,
          allowed_treasury_ids: (profile as any)?.allowed_treasury_ids || undefined
        } : {
          id: user.id,
          name: (user.user_metadata?.full_name as string) || user.email || '',
          username: user.email || '',
          role: roleName as UserRole,
          is_active: true,
          organization_id: (user.user_metadata?.org_id as string) || undefined,
          avatar_url: (user.user_metadata?.avatar_url as string) || undefined,
          hr_scope: hrScope,
          can_view_dashboard: canViewDashboard,
          can_access_mobile: canAccessMobile,
          dashboard_view_mode: dashboardViewMode,
          allowed_treasury_ids: undefined
        };

        // 🔒 صمام أمان حاسم: منع الموظفين المعطلين أو المغادرين للشركة من الدخول
        if (profile && profile.is_active === false) {
          logger.warn(`Security alert: Access attempt by deactivated user ${user.email} (${user.id})`);
          await supabase.auth.signOut();
          setCurrentUser(null);
          setUserRole(null);
          setUserPermissions(new Set());
          setAuthInitialized(true);
          setIsLoading(false);
          return;
        }

        setCurrentUser(profileData);
        setUserRole(roleName);
        // حفظ بيانات المستخدم للدخول بدون إنترنت (Offline Access Cache)
        secureStorage.setItem('tripro_cached_user_profile', profileData);
        if (profileData.organization_id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profileData.organization_id)) {
          secureStorage.setItem('tripro_last_valid_org_id', profileData.organization_id);
          try { window.localStorage?.setItem('tripro_last_valid_org_id', JSON.stringify(profileData.organization_id)); } catch (e) {}
        }

        // تحسين أمان SaaS: منع الدخول إذا لم تكن المنظمة موجودة (إلا للديمو والمسؤول العام)
        if (roleName !== 'super_admin' && roleName !== 'demo' && !profile?.organization_id && !user.user_metadata?.org_id && user.email !== 'admin') {
            if (process.env.NODE_ENV === 'development') logger.error("Critical Security: User has no assigned organization_id");
            setAuthInitialized(true);
            setIsLoading(false);
            return;
        }

        // تعيين الصلاحيات بناءً على الدور
        if (roleName === 'super_admin' || roleName === 'admin') {
            // صمام أمان ذهبي: نمنح الأدمن *.* دائماً لضمان ظهور الأزرار (إضافة عميل/مورد)
            setUserPermissions(new Set(['*.*']));
        } else if (roleName === 'demo') {
            setUserPermissions(new Set(['*.view', '*.read', '*.create', '*.update', '*.list']));
        } else if (roleName === 'viewer') {
            setUserPermissions(new Set(['*.view', '*.read', '*.list']));
        } else {
            const permsSet = new Set<string>();

            // 1. تحديد معرّف الدور المرتبط بالمنظمة والدور الفعلي في البروفايل (لتفادي تعارض تعدد المنظمات أو role_id قديم)
            let effectiveRoleId = profile?.role_id;
            const targetOrgId = profileData.organization_id;
            if (roleName) {
              let roleQuery = supabase
                .from('roles')
                .select('id')
                .eq('name', roleName);
              if (targetOrgId) {
                roleQuery = roleQuery.eq('organization_id', targetOrgId);
              }
              const { data: matchedRole } = await roleQuery.limit(1).maybeSingle();
              if (matchedRole?.id) {
                effectiveRoleId = matchedRole.id;
              }
            }

            // 2. جلب صلاحيات الدور الأساسي إذا توفر
            if (effectiveRoleId) {
              const { data: rolePerms } = await supabase
                .from('role_permissions')
                .select('permissions(module, action)')
                .eq('role_id', effectiveRoleId) as { data: any[] | null };

              rolePerms?.forEach((p) => {
                const perm = Array.isArray(p.permissions) ? p.permissions[0] : p.permissions;
                if (perm?.module && perm?.action) {
                  permsSet.add(`${perm.module}.${perm.action}`);
                }
              });
            }

            // صمام أمان: إذا كان الدور هو HR ومشتقاته، نضمن وجود الصلاحيات الأساسية للـ HR
            if (roleName === 'hr' || roleName === 'hr_officer' || roleName === 'hr_manager') {
              permsSet.add('hr.view');
              permsSet.add('hr.manage_employee');
              permsSet.add('hr.advances_penalties');
              permsSet.add('hr.payroll_run');
              permsSet.add('reports.view');
            }

            // 3. دمج الصلاحيات المباشرة والخاصة للمستخدم (Direct User Permissions)
            const { data: userPerms } = await supabase
              .from('user_permissions')
              .select('permission_id, permissions(module, action)')
              .eq('user_id', user.id)
              .eq('granted', true) as { data: any[] | null };

            const missingPermIds: string[] = [];

            userPerms?.forEach((up) => {
              const perm = Array.isArray(up.permissions) ? up.permissions[0] : up.permissions;
              if (perm?.module && perm?.action) {
                permsSet.add(`${perm.module}.${perm.action}`);
              } else if (up.permission_id) {
                missingPermIds.push(up.permission_id);
              }
            });

            // استرجاع احتياطي في حال عدم اكتمال PostgREST Join لجدول الصلاحيات
            if (missingPermIds.length > 0) {
              const { data: rawPerms } = await supabase
                .from('permissions')
                .select('id, module, action')
                .in('id', missingPermIds);
              rawPerms?.forEach(p => {
                if (p?.module && p?.action) {
                  permsSet.add(`${p.module}.${p.action}`);
                }
              });
            }

            if (permsSet.size > 0) {
              setUserPermissions(permsSet);
            } else {
              // 🛡️ الأمان الافتراضي: منع الصلاحيات الشاملة لمن ليس له دور محدد (Deny by default)
              if (process.env.NODE_ENV === 'development') {
                  logger.warn(`[Security] User ${user.id} has no role_id assigned. Restricting to read-only permissions.`);
              }
              setUserPermissions(new Set(['*.view', '*.read', '*.list']));
            }
        }

        await fetchUsers();
      } catch (error: unknown) {
        if (process.env.NODE_ENV === 'development') logger.error("Error handling auth change:", error);
        setCurrentUser(null);
      } finally {
        if (user) {
          inFlightAuthUserId.current = null;
          lastAuthProcessTime.current[user.id] = Date.now();
        }
      }
    } else {
      setCurrentUser(null);
      setUserRole(null);
      setUserPermissions(new Set());
    }
    setAuthInitialized(true);
    setIsLoading(false);
  }, [fetchUsers]);

  // جلب المستخدمين عند بدء التشغيل
  useEffect(() => {
    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      const isSilent = event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED';
      handleAuthChange(session?.user || null, isSilent);
    });

    // Initial check
    supabase.auth.getSession().then(({ data: { session }, error }) => {
        if (error) {
            handleAuthError(error);
            return;
        }

        if (!session) {
            setAuthInitialized(true);
            setIsLoading(false);
        }
    });

    // 🔄 مزامنة صامتة لتحديث الصلاحيات في الخلفية عند عودة التبويب للظهور مع حماية الخادم بكود مهلة (60 ثانية)
    let lastVisibilitySync = 0;
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastVisibilitySync < 60_000) {
          return;
        }
        lastVisibilitySync = now;
        supabase.auth.getSession().then(({ data: { session } }) => {
          if (session?.user) {
            handleAuthChange(session.user, true);
          }
        });
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      authListener.subscription.unsubscribe();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [handleAuthChange, fetchUsers, handleAuthError]);

  const login = async (email: string, password: string) => {
    const sanitizedEmailRaw = sanitizeHtml(email.toLowerCase().trim());
    const isOffline = !navigator.onLine;

    // 🔒 إلغاء أي تجاوز صريح لكلمة المرور: يجب التحقق من صحة المدخلات لكافة الحسابات
    const validation = validateData<{ email: string; password: string }>(
      LoginSchema,
      { email: sanitizedEmailRaw, password }
    );

    if (!validation.success) {
      return { success: false, message: validation.errors?.[0] || 'بيانات غير صحيحة' };
    }

    const finalEmail = validation.data!.email;
    const finalPassword = validation.data!.password;

    // 🔐 فحص المستخدم المخزن محلياً في حال انقطاع النت التام
    // الأمان الصارم: يُسمح بالدخول فقط لمستخدم مُخزن مسبقاً وبكلمة مرور صحيحة مطابقة للـ hash
    if (isOffline) {
      const cachedUser = secureStorage.getItem<User>('tripro_cached_user_profile');
      const cachedPasswordHash = secureStorage.getItem<string>('tripro_offline_pw_hash');
      const cachedAt = secureStorage.getItem<number>('tripro_offline_cached_at');
      const MAX_OFFLINE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

      if (cachedUser && cachedUser.username.toLowerCase() === finalEmail.toLowerCase() && cachedPasswordHash) {
        if (cachedUser.is_active === false) {
          return { success: false, message: 'تم تعطيل هذا الحساب. يرجى التواصل مع إدارة النظام.' };
        }
        if (cachedAt && (Date.now() - cachedAt > MAX_OFFLINE_TTL_MS)) {
          return { 
            success: false, 
            message: 'انتهت صلاحية جلسة العمل بدون إنترنت (تتجاوز 7 أيام). يُرجى الاتصال بالإنترنت لتجديد الصلاحية.' 
          };
        }
        try {
          const msgBuffer = new TextEncoder().encode(finalPassword + cachedUser.id);
          const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
          const inputHashHex = Array.from(new Uint8Array(hashBuffer))
            .map(b => b.toString(16).padStart(2, '0')).join('');

          if (inputHashHex === cachedPasswordHash) {
            setCurrentUser(cachedUser);
            setUserRole(cachedUser.role);
            const cachedPermissions = secureStorage.getItem<string[]>('tripro_offline_permissions') || [];
            setUserPermissions(new Set(cachedPermissions.length > 0 ? cachedPermissions : [cachedUser.role + '.*']));
            setAuthInitialized(true);
            return { success: true };
          } else {
            return { success: false, message: 'كلمة المرور غير صحيحة في وضع عدم الاتصال' };
          }
        } catch (e) {
          logger.error('[Offline Auth] Hash verification failed:', e);
          return { success: false, message: 'فشل التحقق من كلمة المرور في وضع عدم الاتصال' };
        }
      }

      return { success: false, message: 'أنت غير متصل بالإنترنت. يجب تسجيل الدخول لمرة واحدة على الأقل أثناء الاتصال.' };
    }

    try {
      const { data: authData, error } = await supabase.auth.signInWithPassword({
        email: finalEmail,
        password: finalPassword
      });
      
      if (error) {
        // إذا كان الجهاز غير متصل بالإنترنت وفشل الاتصال، نتحقق من الكاش المحلي للمستخدم بكلمة المرور
        if (!navigator.onLine || error.message?.includes('Failed to fetch') || error.message?.includes('NetworkError')) {
          const cachedUser = secureStorage.getItem<User>('tripro_cached_user_profile');
          const cachedPasswordHash = secureStorage.getItem<string>('tripro_offline_pw_hash');

          if (cachedUser && cachedUser.username.toLowerCase() === finalEmail.toLowerCase() && cachedPasswordHash) {
            if (cachedUser.is_active === false) {
              return { success: false, message: 'تم تعطيل هذا الحساب. يرجى التواصل مع إدارة النظام.' };
            }
            try {
              const msgBuffer = new TextEncoder().encode(finalPassword + cachedUser.id);
              const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
              const inputHashHex = Array.from(new Uint8Array(hashBuffer))
                .map(b => b.toString(16).padStart(2, '0')).join('');

              if (inputHashHex === cachedPasswordHash) {
                setCurrentUser(cachedUser);
                setUserRole(cachedUser.role);
                const cachedPermissions = secureStorage.getItem<string[]>('tripro_offline_permissions') || [];
                setUserPermissions(new Set(cachedPermissions.length > 0 ? cachedPermissions : [cachedUser.role + '.*']));
                setAuthInitialized(true);
                return { success: true };
              }
            } catch (e) {
              logger.error('[Offline Auth] Hash verification failed:', e);
            }
          }
          return { success: false, message: 'فشل الاتصال بالخادم. يُرجى الاتصال بالإنترنت والمحاولة مجدداً.' };
        }
        logger.error('Login error:', error);
        return { success: false, message: error.message || 'بيانات الدخول غير صحيحة' };
      }

      // التحقق من حالة تفعيل الحساب في profiles فور تسجيل الدخول الناجح لمنع الموظفين المغادرين
      if (authData?.user) {
        const { data: profile } = await supabase.from('profiles').select('is_active').eq('id', authData.user.id).maybeSingle();
        if (profile && profile.is_active === false) {
          await supabase.auth.signOut();
          return { success: false, message: 'تم تعطيل هذا الحساب من قِبل إدارة الشركة. يرجى التواصل مع إدارة النظام.' };
        }
      }

      // 🔐 عند نجاح تسجيل الدخول بالإنترنت: حفظ hash كلمة المرور محلياً بأمان
      try {
        const { data: { user } } = await supabase.auth.getUser();
        const userId = user?.id || finalEmail;
        const msgBuffer = new TextEncoder().encode(finalPassword + userId);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
        const hashHex = Array.from(new Uint8Array(hashBuffer))
          .map(b => b.toString(16).padStart(2, '0')).join('');
        secureStorage.setItem('tripro_offline_pw_hash', hashHex);
        secureStorage.setItem('tripro_offline_cached_at', Date.now());
      } catch (hashErr) {
        logger.warn('[Auth] Could not cache offline password hash:', hashErr);
      }

      return { success: true };
    } catch (error) {
      // وضع العمل بدون إنترنت عند انقطاع الاتصال التام (Offline Resilience Fallback)
      if (!navigator.onLine || error?.message?.includes('Failed to fetch') || error?.message?.includes('NetworkError')) {
        const cachedUser = secureStorage.getItem<User>('tripro_cached_user_profile');
        const cachedPasswordHash = secureStorage.getItem<string>('tripro_offline_pw_hash');
        const cachedAt = secureStorage.getItem<number>('tripro_offline_cached_at');
        const MAX_OFFLINE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

        if (cachedUser && cachedUser.username.toLowerCase() === finalEmail.toLowerCase() && cachedPasswordHash) {
          if (cachedUser.is_active === false) {
            return { success: false, message: 'تم تعطيل هذا الحساب. يرجى التواصل مع إدارة النظام.' };
          }
          if (cachedAt && (Date.now() - cachedAt > MAX_OFFLINE_TTL_MS)) {
            return { 
              success: false, 
              message: 'انتهت صلاحية جلسة العمل بدون إنترنت (تتجاوز 7 أيام). يُرجى الاتصال بالإنترنت لتجديد الصلاحية.' 
            };
          }
          try {
            const msgBuffer = new TextEncoder().encode(finalPassword + cachedUser.id);
            const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
            const inputHashHex = Array.from(new Uint8Array(hashBuffer))
              .map(b => b.toString(16).padStart(2, '0')).join('');

            if (inputHashHex === cachedPasswordHash) {
              setCurrentUser(cachedUser);
              setUserRole(cachedUser.role);
              const cachedPermissions = secureStorage.getItem<string[]>('tripro_offline_permissions') || [];
              setUserPermissions(new Set(cachedPermissions.length > 0 ? cachedPermissions : [cachedUser.role + '.*']));
              setAuthInitialized(true);
              return { success: true };
            }
          } catch (hashErr) {
            logger.warn('[Offline Auth] Hash verification failed:', hashErr);
          }
        }
        return { success: false, message: 'فشل الاتصال بالخادم. يُرجى الاتصال بالإنترنت والمحاولة مجدداً.' };
      }
      logger.error('Login exception:', error);
      return { success: false, message: error?.message || 'حدث خطأ في الاتصال بنظام تسجيل الدخول' };
    }
  };

  const logout = async () => {
    // التحقق مما إذا كان المستخدم الحالي هو مستخدم الديمو
    const isDemo = userRole === 'demo';

    // 🛡️ 1. مسح الحالة محلياً فوراً لمنع أي طلبات معلقة
    setCurrentUser(null);
    setUserRole(null);
    setUserPermissions(new Set());
    setIsLoading(false);

    // 🧹 2. تنظيف يدوي شامل لكافة التوكنات ومفاتيح الجلسات (سوبابيز والنظام)
    clearSessionData();

    // 🗑️ 3. تنظيف كاش الـ Service Worker لضمان عدم بقاء استجابات مخزنة مؤقتاً
    if (typeof window !== 'undefined' && 'caches' in window) {
      try {
        const cacheKeys = await caches.keys();
        await Promise.all(
          cacheKeys.map(key => {
            if (key.includes('runtime') || key.includes('tripro')) {
              return caches.delete(key);
            }
            return Promise.resolve(false);
          })
        );
      } catch (e) {
        logger.warn('Cache clearing warning:', e);
      }
    }

    // 🚪 4. تنفيذ تسجيل الخروج من سوبابايز: محلياً أولاً لضمان إلغاء التوكن، ثم عالمياً
    try {
      await supabase.auth.signOut({ scope: 'local' });
    } catch (e) {
      /* ignore */
    }
    try {
      await supabase.auth.signOut({ scope: 'global' });
    } catch (e) {
      /* ignore */
    }

    // 5. إذا كان المستخدم هو الديمو، قم بإعادة تعيين البيانات بعد الخروج
    if (isDemo) {
      try {
        await supabase.functions.invoke('reset-demo');
      } catch (error) {
        logger.error('Failed to reset demo data:', error);
      }
    }

    // 🚀 6. تحويل فوري وقسري لصفحة تسجيل الدخول مع إعادة تحميل الصفحة لمحو أي آثار في الذاكرة
    window.location.hash = '/login';
    window.location.reload();
  };

  const can = useCallback(
    (module: string, action: string): boolean => {
      return evaluatePermission(module, action, userRole, userPermissions, currentUser);
    },
    [userRole, userPermissions, currentUser]
  );

  const refreshPermissions = async () => {
    if (currentUser) {
        // إعادة تحميل صلاحيات المستخدم الحالي في الخلفية دون إعادة تعيين الشاشة
        await handleAuthChange({ id: currentUser.id, email: currentUser.username } as unknown as SupabaseUser, true);
        // إعادة تحميل قائمة المستخدمين
        await fetchUsers();
    }
  };

  const value = {
    currentUser,
    users,
    userRole,
    userPermissions,
    authInitialized,
    isLoading,
    login,
    logout,
    can,
    refreshPermissions
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};