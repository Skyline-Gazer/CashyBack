import {
  Activity,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  History,
  Lock,
  LogOut,
  RefreshCw,
  Server,
  Shield,
} from 'lucide-react';
import React, {useCallback, useEffect, useState} from 'react';
import {formatDateTime, formatMinorCurrency} from '../lib/format';
import type {
  AdminAuthStatusDTO,
  AdminProviderStatusDTO,
  ConversionRecordDTO,
  DataOrigin,
  LedgerTotalsByCurrency,
  OrderNormalizedStatus,
  OrderRecordDTO,
  PlatformId,
  SecurityEventDTO,
  SyncStateDTO,
} from '../shared/contracts';

type AdminTab = 'ledger' | 'conversions' | 'providers' | 'security';

interface AdjustmentRow {
  id: number;
  previous_status: string;
  new_status: string;
  previous_estimated_minor: number;
  new_estimated_minor: number;
  previous_settled_minor: number;
  new_settled_minor: number;
  reason: string;
  created_at: string;
}

interface AdminConsoleViewProps {
  token: string | null;
  onTokenChange: (token: string | null) => void;
}

const ORDER_STATUS_LABELS: Record<OrderNormalizedStatus, {label: string; cls: string}> = {
  estimated: {label: '预估中', cls: 'text-teal-700 dark:text-teal-400'},
  pending: {label: '待确认', cls: 'text-amber-700 dark:text-amber-400'},
  settled: {label: '已结算', cls: 'text-emerald-700 dark:text-emerald-400'},
  invalidated: {label: '已失效', cls: 'text-red-700 dark:text-red-400'},
};

export const AdminConsoleView: React.FC<AdminConsoleViewProps> = ({
  token,
  onTokenChange,
}) => {
  const [authStatus, setAuthStatus] = useState<AdminAuthStatusDTO | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [devSecret, setDevSecret] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [submittingAuth, setSubmittingAuth] = useState(false);

  // Dashboard state
  const [activeTab, setActiveTab] = useState<AdminTab>('ledger');
  const [originFilter, setOriginFilter] = useState<DataOrigin>('provider_api');
  const [platformFilter, setPlatformFilter] = useState<PlatformId | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<OrderNormalizedStatus | 'all'>('all');

  const [totals, setTotals] = useState<LedgerTotalsByCurrency[]>([]);
  const [orders, setOrders] = useState<OrderRecordDTO[]>([]);
  const [conversions, setConversions] = useState<ConversionRecordDTO[]>([]);
  const [providers, setProviders] = useState<AdminProviderStatusDTO[]>([]);
  const [syncHistory, setSyncHistory] = useState<SyncStateDTO[]>([]);
  const [securityEvents, setSecurityEvents] = useState<SecurityEventDTO[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    type: 'ok' | 'partial' | 'error';
    text: string;
  } | null>(null);
  const [syncingProvider, setSyncingProvider] = useState<PlatformId | null>(null);
  const [probingProvider, setProbingProvider] = useState<PlatformId | null>(null);
  const [expandedOrderId, setExpandedOrderId] = useState<number | null>(null);
  const [adjustmentsMap, setAdjustmentsMap] = useState<Record<number, AdjustmentRow[]>>({});

  const authHeaders = useCallback((): Record<string, string> => {
    return token ? {Authorization: `Bearer ${token}`} : {};
  }, [token]);

  const checkAuthStatus = useCallback(async () => {
    setAuthLoading(true);
    try {
      const resp = await fetch('/api/v1/admin/auth/status', {
        headers: authHeaders(),
      });
      const data = (await resp.json()) as AdminAuthStatusDTO & {ok?: boolean};
      if (data?.ok) {
        setAuthStatus(data);
      }
    } catch {
      setAuthError('无法连接服务端认证状态接口。');
    } finally {
      setAuthLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    void checkAuthStatus();
  }, [checkAuthStatus]);

  const isAuthenticated = Boolean(
    authStatus?.authenticated ||
      (authStatus?.authMode === 'local_dev' && token)
  );

  const loadDashboardData = useCallback(async () => {
    if (!isAuthenticated) return;
    setLoadingData(true);
    try {
      const headers = authHeaders();
      const qs = new URLSearchParams({
        origin: originFilter,
        platform: platformFilter,
        status: statusFilter,
      }).toString();

      const [sumRes, ordRes, convRes, provRes, syncRes, secRes] = await Promise.all([
        fetch(`/api/v1/admin/ledger/summary?origin=${originFilter}&platform=${platformFilter}`, {headers}),
        fetch(`/api/v1/admin/orders?${qs}`, {headers}),
        fetch(`/api/v1/admin/conversions?platform=${platformFilter}`, {headers}),
        fetch('/api/v1/admin/providers', {headers}),
        fetch('/api/v1/admin/sync/history', {headers}),
        fetch('/api/v1/admin/security-events', {headers}),
      ]);

      if (sumRes.status === 401 || ordRes.status === 401) {
        onTokenChange(null);
        setAuthStatus((prev) => (prev ? {...prev, authenticated: false} : prev));
        return;
      }

      const [sumJson, ordJson, convJson, provJson, syncJson, secJson] = (await Promise.all([
        sumRes.json(),
        ordRes.json(),
        convRes.json(),
        provRes.json(),
        syncRes.json(),
        secRes.json(),
      ])) as Array<{ok?: boolean} & Record<string, unknown>>;

      if (sumJson.ok) setTotals(sumJson.totals as LedgerTotalsByCurrency[]);
      if (ordJson.ok) setOrders(ordJson.orders as OrderRecordDTO[]);
      if (convJson.ok) setConversions(convJson.conversions as ConversionRecordDTO[]);
      if (provJson.ok) setProviders(provJson.providers as AdminProviderStatusDTO[]);
      if (syncJson.ok) setSyncHistory(syncJson.history as SyncStateDTO[]);
      if (secJson.ok) setSecurityEvents(secJson.events as SecurityEventDTO[]);
    } catch {
      setActionNotice({type: 'error', text: '加载后台数据失败，请检查网络连接。'});
    } finally {
      setLoadingData(false);
    }
  }, [isAuthenticated, authHeaders, originFilter, platformFilter, statusFilter, onTokenChange]);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  const handleDevAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (devSecret.length < 16) {
      setAuthError('本地开发密钥长度至少 16 个字符（与 .dev.vars 中 LOCAL_DEV_ADMIN_SECRET 一致）。');
      return;
    }
    setSubmittingAuth(true);
    try {
      onTokenChange(devSecret);
      const resp = await fetch('/api/v1/admin/auth/status', {
        headers: {Authorization: `Bearer ${devSecret}`},
      });
      const data = (await resp.json()) as AdminAuthStatusDTO & {ok?: boolean};
      if (!data?.ok || !data.authenticated) {
        setAuthError('本地开发密钥未通过服务端校验。');
        onTokenChange(null);
        return;
      }
      setDevSecret('');
      setAuthStatus(data);
    } catch {
      setAuthError('网络异常，未能完成认证。');
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleLogout = () => {
    onTokenChange(null);
    setAuthStatus((prev) => (prev ? {...prev, authenticated: false} : prev));
    setActionNotice(null);
  };

  const handleTriggerSync = async (providerId: PlatformId) => {
    setSyncingProvider(providerId);
    setActionNotice(null);
    try {
      const resp = await fetch('/api/v1/admin/sync', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...authHeaders()},
        body: JSON.stringify({providerId, windowHours: 24}),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        syncOutcome?: string;
        message?: string;
        continuationHint?: string;
        manualCoverage?: {
          coveredOldestStartIso?: string | null;
          coveredNewestEndIso?: string | null;
          remainingOlderFromIso?: string | null;
        };
      };
      const outcome = data.syncOutcome ?? (data.ok ? 'completed' : 'failed');
      const noticeType =
        outcome === 'completed' ? 'ok' : outcome === 'partial' ? 'partial' : 'error';
      let text = data.message || (noticeType === 'ok' ? '同步已完成' : '同步受阻或失败');
      if (noticeType === 'partial' && data.manualCoverage) {
        const c = data.manualCoverage;
        if (c.coveredOldestStartIso && c.coveredNewestEndIso) {
          text += `\n已覆盖：${formatDateTime(c.coveredOldestStartIso)} ～ ${formatDateTime(c.coveredNewestEndIso)}`;
        }
        if (c.remainingOlderFromIso) {
          text += `\n未查时段起始于：${formatDateTime(c.remainingOlderFromIso)}`;
        }
        if (data.continuationHint) {
          text += `\n${data.continuationHint}`;
        }
      }
      setActionNotice({type: noticeType, text});
      if (providerId === 'sandbox' && data.ok) {
        setOriginFilter('sandbox_test');
      }
      await loadDashboardData();
    } catch {
      setActionNotice({type: 'error', text: '触发订单同步时发生网络错误。'});
    } finally {
      setSyncingProvider(null);
    }
  };

  const handleProbeProvider = async (providerId: PlatformId) => {
    setProbingProvider(providerId);
    setActionNotice(null);
    try {
      const resp = await fetch(`/api/v1/admin/providers/${providerId}/probe`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        message?: string;
        probe?: {ok?: boolean; message?: string};
      };
      setActionNotice({
        type: data?.probe?.ok ? 'ok' : 'error',
        text: data?.probe?.message || data?.message || '探测已完成',
      });
      await loadDashboardData();
    } catch {
      setActionNotice({type: 'error', text: '探测请求失败。'});
    } finally {
      setProbingProvider(null);
    }
  };

  const handleExport = async (format: 'csv' | 'json') => {
    try {
      const qs = new URLSearchParams({
        format,
        origin: originFilter,
        platform: platformFilter,
        status: statusFilter,
      }).toString();
      const resp = await fetch(`/api/v1/admin/export?${qs}`, {
        headers: authHeaders(),
      });
      if (!resp.ok) {
        setActionNotice({type: 'error', text: '导出失败，请重新登录。'});
        return;
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cashback-orders-${originFilter}-${new Date().toISOString().slice(0, 10)}.${format}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setActionNotice({type: 'ok', text: `已导出脱敏 ${format.toUpperCase()} 账本文件（不含任何密钥）。`});
    } catch {
      setActionNotice({type: 'error', text: '导出账本时发生错误。'});
    }
  };

  const toggleOrderAdjustments = async (orderId: number) => {
    if (expandedOrderId === orderId) {
      setExpandedOrderId(null);
      return;
    }
    setExpandedOrderId(orderId);
    if (!adjustmentsMap[orderId]) {
      try {
        const resp = await fetch(`/api/v1/admin/orders/${orderId}/adjustments`, {
          headers: authHeaders(),
        });
        const data = (await resp.json()) as {ok?: boolean; adjustments?: AdjustmentRow[]};
        if (data.ok && data.adjustments) {
          setAdjustmentsMap((prev) => ({...prev, [orderId]: data.adjustments!}));
        }
      } catch {
        // Ignore
      }
    }
  };

  // --- Loading Auth Gate ---
  if (authLoading) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center text-sm text-slate-500 dark:text-slate-400">
        正在核验服务端认证状态…
      </div>
    );
  }

  // --- Unauthenticated Server-Side Auth Gate ---
  if (!isAuthenticated) {
    return (
      <div className="max-w-md mx-auto px-4 py-10 sm:py-16">
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-teal-700 dark:text-teal-400">
              <Lock className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-50">
              私有后台（Cloudflare Access）
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {authStatus?.authMode === 'local_dev'
                ? '本地开发模式：在下方输入 .dev.vars 中的 LOCAL_DEV_ADMIN_SECRET。该方式不会在生产环境启用。'
                : '生产环境由 Cloudflare Access 保护 /admin 与 /api/v1/admin/*。请先完成 Access 登录后刷新此页；Worker 会验证 Cf-Access-Jwt-Assertion，不信任客户端伪造身份。'}
            </p>
          </div>

          {authStatus?.authMode === 'local_dev' ? (
            <form onSubmit={handleDevAuthSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="dev-admin-secret"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300"
                >
                  本地开发管理密钥
                </label>
                <input
                  id="dev-admin-secret"
                  type="password"
                  autoComplete="off"
                  required
                  value={devSecret}
                  onChange={(e) => setDevSecret(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              {authError && (
                <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-400">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={submittingAuth}
                className="w-full min-h-[46px] rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 text-white text-sm font-medium transition-colors cursor-pointer disabled:opacity-60"
              >
                {submittingAuth ? '正在验证…' : '进入本地后台'}
              </button>
            </form>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              若已登录 Access 仍无法进入，请检查 Worker 绑定 CF_ACCESS_TEAM_DOMAIN 与 CF_ACCESS_AUD 是否与
              Access 应用一致。
            </p>
          )}
        </div>
      </div>
    );
  }

  // --- Authenticated Admin Workspace (240px desktop sidebar + high-density ledger) ---
  const primaryTotal = totals[0] ?? {
    currency: 'CNY',
    scale: 100,
    estimatedMinor: 0,
    pendingMinor: 0,
    settledMinor: 0,
    invalidatedMinor: 0,
    orderCount: 0,
    lastSyncedAt: null,
    dataOrigin: originFilter,
  };

  const navItems: Array<{id: AdminTab; label: string; icon: React.ReactNode}> = [
    {id: 'ledger', label: '收益账本', icon: <FileSpreadsheet className="w-4 h-4" />},
    {id: 'conversions', label: '转链记录', icon: <History className="w-4 h-4" />},
    {id: 'providers', label: '平台与同步', icon: <Server className="w-4 h-4" />},
    {id: 'security', label: '安全审计', icon: <Shield className="w-4 h-4" />},
  ];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="flex flex-col lg:flex-row gap-6 lg:gap-8 items-start">
        {/* Sidebar Navigation (240px on desktop) */}
        <aside className="w-full lg:w-60 shrink-0 space-y-4">
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3">
            <div className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
              私有管理控制台
            </div>
            <nav className="grid grid-cols-2 lg:grid-cols-1 gap-1" aria-label="后台分区导航">
              {navItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`min-h-[42px] px-3 py-2 rounded-xl text-sm font-medium flex items-center gap-2.5 transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="mt-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={handleLogout}
                className="w-full min-h-[40px] px-3 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 flex items-center gap-2.5 transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>退出管理员会话</span>
              </button>
            </div>
          </div>

          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-1.5 text-xs text-slate-500 dark:text-slate-400">
            <div className="font-medium text-slate-700 dark:text-slate-300">会话与口径说明</div>
            <p className="leading-relaxed">
              令牌仅存于当前页面内存；真实联盟数据与沙箱测试数据分表口径汇总，永不混算。
            </p>
          </div>
        </aside>

        {/* Main Admin Content Viewport */}
        <div className="flex-1 min-w-0 w-full space-y-6">
          {/* Top Breadcrumb & Primary Action Row */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                CashBack / 私有后台 / {navItems.find((i) => i.id === activeTab)?.label}
              </div>
              <h1 className="text-xl sm:text-2xl font-semibold text-slate-900 dark:text-slate-50 mt-0.5">
                {navItems.find((i) => i.id === activeTab)?.label}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void loadDashboardData()}
                disabled={loadingData}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
                <span>刷新数据</span>
              </button>

              {activeTab === 'ledger' && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleExport('csv')}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出 CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExport('json')}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出 JSON</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {actionNotice && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-sm whitespace-pre-wrap ${
                actionNotice.type === 'ok'
                  ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                  : actionNotice.type === 'partial'
                    ? 'border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/30 text-sky-900 dark:text-sky-200'
                    : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
              }`}
            >
              {actionNotice.text}
            </div>
          )}

          {/* TAB 1: COMMISSION LEDGER */}
          {activeTab === 'ledger' && (
            <div className="space-y-6">
              {/* Origin Switcher (Strict Real vs Sandbox Isolation) */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg self-start">
                  <button
                    type="button"
                    onClick={() => setOriginFilter('provider_api')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      originFilter === 'provider_api'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    真实联盟数据 (provider_api)
                  </button>
                  <button
                    type="button"
                    onClick={() => setOriginFilter('sandbox_test')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                      originFilter === 'sandbox_test'
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    沙箱测试数据 (sandbox_test)
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={syncingProvider !== null}
                    onClick={() =>
                      void handleTriggerSync(
                        originFilter === 'sandbox_test' ? 'sandbox' : 'jd'
                      )
                    }
                    className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500 text-white text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${syncingProvider ? 'animate-spin' : ''}`}
                    />
                    <span>
                      {originFilter === 'sandbox_test'
                        ? '运行沙箱幂等订单同步'
                        : '同步京东真实订单'}
                    </span>
                  </button>
                </div>
              </div>

              {/* 4-Column Tabular KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    预估佣金 · estimated
                  </div>
                  <div className="font-mono-num text-2xl font-semibold text-slate-900 dark:text-slate-50">
                    {formatMinorCurrency(
                      primaryTotal.estimatedMinor,
                      primaryTotal.currency,
                      primaryTotal.scale
                    )}
                  </div>
                  <div className="text-xs text-slate-400 dark:text-slate-500">
                    {primaryTotal.currency} · 整数分口径
                  </div>
                </div>

                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    待确认 · pending
                  </div>
                  <div className="font-mono-num text-2xl font-semibold text-amber-700 dark:text-amber-400">
                    {formatMinorCurrency(
                      primaryTotal.pendingMinor,
                      primaryTotal.currency,
                      primaryTotal.scale
                    )}
                  </div>
                  <div className="text-xs text-slate-400 dark:text-slate-500">
                    尚未达到结算阶段
                  </div>
                </div>

                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    已结算 · settled
                  </div>
                  <div className="font-mono-num text-2xl font-semibold text-emerald-700 dark:text-emerald-400">
                    {formatMinorCurrency(
                      primaryTotal.settledMinor,
                      primaryTotal.currency,
                      primaryTotal.scale
                    )}
                  </div>
                  <div className="text-xs text-slate-400 dark:text-slate-500">
                    以平台结算明细为准
                  </div>
                </div>

                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 space-y-1">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    失效订单额 · invalidated
                  </div>
                  <div className="font-mono-num text-2xl font-semibold text-slate-600 dark:text-slate-300">
                    {formatMinorCurrency(
                      primaryTotal.invalidatedMinor,
                      primaryTotal.currency,
                      primaryTotal.scale
                    )}
                  </div>
                  <div className="text-xs text-slate-400 dark:text-slate-500">
                    最后同步 {formatDateTime(primaryTotal.lastSyncedAt)}
                  </div>
                </div>
              </div>

              {/* Filter Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
                  {(
                    [
                      ['all', '全部状态'],
                      ['estimated', '预估中'],
                      ['pending', '待确认'],
                      ['settled', '已结算'],
                      ['invalidated', '已失效'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setStatusFilter(val)}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                        statusFilter === val
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
                  共 {orders.length} 条订单行 · 来源 {originFilter}
                </div>
              </div>

              {/* Orders Table */}
              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                {orders.length === 0 ? (
                  <div className="p-8 sm:p-10 text-center space-y-3">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {originFilter === 'provider_api'
                        ? '暂无真实联盟订单数据（未配置京东凭证或尚未产生真实订单）'
                        : '暂无沙箱测试订单记录'}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto leading-relaxed">
                      {originFilter === 'provider_api'
                        ? '系统严格禁止把 Mock 数据冒充真实收益。配置 JD_APP_KEY / JD_APP_SECRET / JD_SITE_ID 后可点击同步拉取真实订单；也可切换至「沙箱测试数据」演练幂等对账与退款调账。'
                        : '点击上方「运行沙箱幂等订单同步」即可导入首波测试订单；再次点击将演练部分退款调账、失效清零与重复同步不增佣金的幂等校验。'}
                    </p>
                    {originFilter === 'provider_api' ? (
                      <button
                        type="button"
                        onClick={() => setOriginFilter('sandbox_test')}
                        className="inline-flex items-center min-h-[40px] px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        切换到沙箱测试数据演练幂等对账
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleTriggerSync('sandbox')}
                        className="inline-flex items-center min-h-[40px] px-4 py-2 rounded-lg bg-teal-700 text-white text-xs font-medium hover:bg-teal-800 cursor-pointer"
                      >
                        立即运行沙箱同步
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                          <th className="py-3 px-4 font-medium">订单行 / 商品</th>
                          <th className="py-3 px-4 font-medium">状态（平台原值）</th>
                          <th className="py-3 px-4 font-medium text-right">实付</th>
                          <th className="py-3 px-4 font-medium text-right">预估佣金</th>
                          <th className="py-3 px-4 font-medium text-right">结算佣金</th>
                          <th className="py-3 px-4 font-medium text-right">调账</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {orders.map((order) => {
                          const st = ORDER_STATUS_LABELS[order.normalizedStatus];
                          const isExpanded = expandedOrderId === order.id;
                          return (
                            <React.Fragment key={order.id}>
                              <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                                <td className="py-3 px-4 max-w-xs">
                                  <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                                    {order.itemTitle}
                                  </div>
                                  <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num mt-0.5">
                                    {order.providerId.toUpperCase()} · {order.providerOrderLineId} ·{' '}
                                    {formatDateTime(order.orderedAt)}
                                  </div>
                                </td>
                                <td className="py-3 px-4 whitespace-nowrap">
                                  <div className={`text-xs font-medium ${st.cls}`}>{st.label}</div>
                                  <div className="text-xs font-mono-num text-slate-400 dark:text-slate-500">
                                    {order.rawStatus}
                                  </div>
                                </td>
                                <td className="py-3 px-4 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                  {formatMinorCurrency(order.paidAmountMinor, order.currency, order.scale)}
                                </td>
                                <td className="py-3 px-4 text-right font-mono-num text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                  {formatMinorCurrency(
                                    order.estimatedCommissionMinor,
                                    order.currency,
                                    order.scale
                                  )}
                                </td>
                                <td className="py-3 px-4 text-right font-mono-num font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                  {formatMinorCurrency(
                                    order.settledCommissionMinor,
                                    order.currency,
                                    order.scale
                                  )}
                                </td>
                                <td className="py-3 px-4 text-right whitespace-nowrap">
                                  {order.adjustmentCount > 0 ? (
                                    <button
                                      type="button"
                                      onClick={() => void toggleOrderAdjustments(order.id)}
                                      className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                                    >
                                      <span className="font-mono-num">{order.adjustmentCount} 次</span>
                                      {isExpanded ? (
                                        <ChevronUp className="w-3.5 h-3.5" />
                                      ) : (
                                        <ChevronDown className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  ) : (
                                    <span className="text-xs text-slate-400">无</span>
                                  )}
                                </td>
                              </tr>
                              {isExpanded && (
                                <tr className="bg-slate-50/70 dark:bg-slate-950/40">
                                  <td colSpan={6} className="px-4 py-3 text-xs space-y-2">
                                    <div className="font-medium text-slate-700 dark:text-slate-300">
                                      订单变更与调账审计记录
                                    </div>
                                    {(adjustmentsMap[order.id] ?? []).map((adj) => (
                                      <div
                                        key={adj.id}
                                        className="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-400 font-mono-num"
                                      >
                                        <span>
                                          {adj.previous_status} → {adj.new_status} · 预估{' '}
                                          {formatMinorCurrency(adj.previous_estimated_minor)} →{' '}
                                          {formatMinorCurrency(adj.new_estimated_minor)} · 结算{' '}
                                          {formatMinorCurrency(adj.previous_settled_minor)} →{' '}
                                          {formatMinorCurrency(adj.new_settled_minor)}
                                        </span>
                                        <span className="font-sans">{adj.reason}</span>
                                        <span>{formatDateTime(adj.created_at)}</span>
                                      </div>
                                    ))}
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: CONVERSIONS LOG */}
          {activeTab === 'conversions' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
                  {(
                    [
                      ['all', '全部平台'],
                      ['jd', '京东'],
                      ['sandbox', '沙箱'],
                      ['taobao', '淘宝'],
                      ['pdd', '拼多多'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setPlatformFilter(val)}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                        platformFilter === val
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  注：转链次数不等于订单数量，也不直接计入有效佣金
                </span>
              </div>

              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                {conversions.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                    暂无转链记录。在公开首页执行一次转链后即可在此查看脱敏摘要与上游耗时。
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                          <th className="py-3 px-4 font-medium">时间</th>
                          <th className="py-3 px-4 font-medium">平台 / 来源</th>
                          <th className="py-3 px-4 font-medium">脱敏物料摘要</th>
                          <th className="py-3 px-4 font-medium">结果 / 错误码</th>
                          <th className="py-3 px-4 font-medium text-right">耗时</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {conversions.map((c) => (
                          <tr
                            key={c.id}
                            className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                          >
                            <td className="py-3 px-4 font-mono-num text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                              {formatDateTime(c.createdAt)}
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="text-xs font-medium text-slate-900 dark:text-slate-100 uppercase">
                                {c.platform}
                              </div>
                              <div className="text-xs font-mono-num text-slate-400">
                                {c.source}
                              </div>
                            </td>
                            <td className="py-3 px-4 max-w-sm">
                              <div className="text-xs sm:text-sm text-slate-800 dark:text-slate-200 truncate">
                                {c.materialSummary}
                              </div>
                              <div className="text-xs font-mono-num text-slate-400">{c.id}</div>
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap">
                              <span
                                className={`text-xs font-medium ${
                                  c.status === 'converted'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : c.status === 'ambiguous'
                                      ? 'text-amber-700 dark:text-amber-400'
                                      : 'text-red-700 dark:text-red-400'
                                }`}
                              >
                                {c.status === 'converted'
                                  ? '成功'
                                  : c.status === 'ambiguous'
                                    ? '多链接待选'
                                    : '失败'}
                              </span>
                              {c.errorCode && (
                                <div className="text-xs font-mono-num text-slate-400">
                                  {c.errorCode}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right font-mono-num text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {c.latencyMs} ms
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: PROVIDERS & SYNC MANAGEMENT */}
          {activeTab === 'providers' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {providers.map((p) => (
                  <div
                    key={p.id}
                    className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
                          {p.tier} · {p.id} · {p.dataOrigin}
                        </div>
                        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                          {p.name}
                        </h3>
                      </div>
                      <span
                        className={`text-xs font-medium whitespace-nowrap ${
                          p.verificationState === 'verified'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : p.verificationState === 'sandbox_only'
                              ? 'text-teal-700 dark:text-teal-400'
                              : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {p.verificationState === 'verified'
                          ? '已配置真实凭证'
                          : p.verificationState === 'sandbox_only'
                            ? '沙箱契约可用'
                            : p.verificationState === 'planned'
                              ? '规划中'
                              : '未配置密钥 (BLOCKED)'}
                      </span>
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      {p.note}
                    </p>

                    <div className="grid grid-cols-2 gap-y-1.5 text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
                      <span className="text-slate-500 dark:text-slate-400">归因身份（脱敏）</span>
                      <span className="font-mono-num text-right text-slate-800 dark:text-slate-200 truncate">
                        {p.credentialSummary.attributionLabel}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">转链 / 订单数</span>
                      <span className="font-mono-num text-right text-slate-800 dark:text-slate-200">
                        {p.conversionCount} / {p.orderCount}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">最后探测时间</span>
                      <span className="font-mono-num text-right text-slate-800 dark:text-slate-200">
                        {formatDateTime(p.lastProbeAt)}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">最后订单同步</span>
                      <span className="font-mono-num text-right text-slate-800 dark:text-slate-200">
                        {formatDateTime(p.lastSyncAt)}
                      </span>
                    </div>

                    <div className="text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                      能力声明：
                      {Object.entries(p.capabilities)
                        .filter(([, enabled]) => enabled)
                        .map(([cap]) => cap)
                        .join(' · ')}
                    </div>

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={probingProvider === p.id}
                        onClick={() => void handleProbeProvider(p.id)}
                        className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <Activity className="w-3.5 h-3.5" />
                        <span>{probingProvider === p.id ? '探测中…' : '探测连通性'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={syncingProvider === p.id}
                        onClick={() => void handleTriggerSync(p.id)}
                        className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:opacity-90 transition-opacity inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${syncingProvider === p.id ? 'animate-spin' : ''}`}
                        />
                        <span>手动同步订单</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Sync Watermark History */}
              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    订单同步水位记录（sync_state）
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    密钥仅通过服务端环境变量配置，管理端永不回显
                  </span>
                </div>
                {syncHistory.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    暂无同步执行记录
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                          <th className="py-2.5 px-4 font-medium">时间</th>
                          <th className="py-2.5 px-4 font-medium">平台</th>
                          <th className="py-2.5 px-4 font-medium">状态</th>
                          <th className="py-2.5 px-4 font-medium text-right">拉取 / 新增 / 调账</th>
                          <th className="py-2.5 px-4 font-medium">说明</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {syncHistory.map((s) => (
                          <tr key={s.id}>
                            <td className="py-2.5 px-4 font-mono-num text-slate-500 whitespace-nowrap">
                              {formatDateTime(s.createdAt)}
                            </td>
                            <td className="py-2.5 px-4 font-mono-num uppercase text-slate-800 dark:text-slate-200">
                              {s.providerId}
                            </td>
                            <td className="py-2.5 px-4 whitespace-nowrap">
                              <span
                                className={
                                  s.status === 'success'
                                    ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                    : s.status === 'blocked'
                                      ? 'text-amber-700 dark:text-amber-400 font-medium'
                                      : 'text-red-700 dark:text-red-400 font-medium'
                                }
                              >
                                {s.status.toUpperCase()}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono-num text-slate-700 dark:text-slate-300 whitespace-nowrap">
                              {s.fetchedCount} / {s.upsertedCount} / {s.adjustedCount}
                            </td>
                            <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 max-w-sm truncate">
                              {s.errorMessage || `水位 ${formatDateTime(s.watermark)}`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: SECURITY EVENTS */}
          {activeTab === 'security' && (
            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  最小化安全事件记录（不含明文 Token、Cookie 或原始密钥）
                </h3>
              </div>
              {securityEvents.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  暂无安全拦截事件。归因参数篡改、内网地址拦截、未授权后台直访和触发限流均会自动留痕。
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                        <th className="py-2.5 px-4 font-medium">时间</th>
                        <th className="py-2.5 px-4 font-medium">事件类型</th>
                        <th className="py-2.5 px-4 font-medium">脱敏详情</th>
                        <th className="py-2.5 px-4 font-medium text-right">IP 哈希</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {securityEvents.map((ev) => (
                        <tr key={ev.id}>
                          <td className="py-2.5 px-4 font-mono-num text-slate-500 whitespace-nowrap">
                            {formatDateTime(ev.createdAt)}
                          </td>
                          <td className="py-2.5 px-4 font-mono-num font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
                            {ev.eventType}
                          </td>
                          <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">
                            {ev.detail}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono-num text-slate-400 whitespace-nowrap">
                            {ev.ipHash}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
