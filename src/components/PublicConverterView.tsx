import {
  AlertTriangle,
  ArrowRight,
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import React, {useEffect, useMemo, useState} from 'react';
import {useOnlineStatus} from '../hooks/usePWAInstall';
import {
  clearLocalRecentConversions,
  copyToClipboard,
  formatDateTime,
  formatMinorCurrency,
  isSafeHttpUrl,
  loadLocalRecentConversions,
  previewDetectLinks,
  saveLocalRecentConversion,
  type LocalRecentConversion,
} from '../lib/format';
import type {
  ConvertResponse,
  PublicProviderInfo,
} from '../shared/contracts';

interface PublicConverterViewProps {
  onNavigateShortcuts: () => void;
}

const SAMPLE_SANDBOX_TEXT =
  '【沙箱测试】Keychron Q1 Pro 无线机械键盘限时好价 https://demo-mall.example/item/10086 复制链接打开';
const SAMPLE_AMBIGUOUS_TEXT =
  '对比两款商品：键盘 https://demo-mall.example/item/10086 和耳机 https://demo-mall.example/item/20480 看看哪个划算';
const SAMPLE_JD_TEXT =
  '我在京东发现了一件好物，快来看看 https://item.jd.com/100012043978.html';

function verificationLabel(state: PublicProviderInfo['verificationState']): {
  text: string;
  className: string;
} {
  switch (state) {
    case 'verified':
      return {text: '真实 API 已就绪', className: 'text-emerald-700 dark:text-emerald-400'};
    case 'sandbox_only':
      return {text: '沙箱契约测试可用', className: 'text-teal-700 dark:text-teal-400'};
    case 'not_configured':
      return {text: '待配置服务端凭证', className: 'text-amber-700 dark:text-amber-400'};
    case 'planned':
      return {text: '规划中（仅识别）', className: 'text-slate-500 dark:text-slate-400'};
    default:
      return {text: '连接异常', className: 'text-red-700 dark:text-red-400'};
  }
}

export const PublicConverterView: React.FC<PublicConverterViewProps> = ({
  onNavigateShortcuts,
}) => {
  const isOnline = useOnlineStatus();
  const [inputText, setInputText] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ConvertResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [providers, setProviders] = useState<PublicProviderInfo[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [recentHistory, setRecentHistory] = useState<LocalRecentConversion[]>(() =>
    loadLocalRecentConversions()
  );

  const preview = useMemo(() => previewDetectLinks(inputText), [inputText]);

  useEffect(() => {
    let active = true;
    fetch('/api/v1/providers')
      .then((r) => r.json())
      .then((raw) => {
        const data = raw as {ok?: boolean; providers?: PublicProviderInfo[]};
        if (active && data?.ok && Array.isArray(data.providers)) {
          setProviders(data.providers);
        }
      })
      .catch(() => {
        // Offline or unreachable; keep empty gracefully
      })
      .finally(() => {
        if (active) setProvidersLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const triggerCopy = async (key: string, value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    }
  };

  const handlePaste = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) {
        setInputText(clip);
        setResult(null);
      }
    } catch {
      // Clipboard read requires user permission in some browsers
    }
  };

  const runConvert = async (selectedUrl?: string) => {
    const trimmed = inputText.trim();
    if (!trimmed) return;
    if (!isOnline) {
      setResult({
        ok: false,
        requestId: 'offline',
        code: 'UPSTREAM_FAILURE',
        message: '当前处于离线状态，无法调用服务端联盟转链接口。',
        nextStep: '恢复网络连接后重试，或查看下方本机已保存的最近记录。',
      });
      return;
    }

    setLoading(true);
    try {
      const payload: {text: string; selectedUrl?: string} = {text: trimmed};
      if (selectedUrl) {
        payload.selectedUrl = selectedUrl;
      }
      const resp = await fetch('/api/v1/convert', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
      });
      const data = (await resp.json()) as ConvertResponse;
      setResult(data);
      if (data.ok) {
        setRecentHistory(saveLocalRecentConversion(data));
      }
    } catch {
      setResult({
        ok: false,
        requestId: 'network_error',
        code: 'UPSTREAM_FAILURE',
        message: '无法连接到转链服务，请检查网络状态。',
        nextStep: '稍后重试，或直接打开原商品链接访问。',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runConvert();
  };

  const handleClearLocalHistory = () => {
    clearLocalRecentConversions();
    setRecentHistory([]);
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Primary Conversion Workspace (7 cols on desktop) */}
        <section
          aria-label="商品链接转链入口"
          className="lg:col-span-7 space-y-6"
        >
          <div className="space-y-2">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
              粘贴商品链接或分享文案，自动转链
            </h1>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
              自动提取链接、识别购物平台并由服务端固定联盟身份生成专属推广链接；无需登录，不记录个人购物账号。
            </p>
          </div>

          <form
            onSubmit={handleSubmit}
            className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="share-input"
                className="text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                商品链接或分享文本
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handlePaste}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>粘贴</span>
                </button>
                {inputText && (
                  <button
                    type="button"
                    onClick={() => {
                      setInputText('');
                      setResult(null);
                    }}
                    className="inline-flex items-center gap-1 min-h-[40px] px-3 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span>清空</span>
                  </button>
                )}
              </div>
            </div>

            <textarea
              id="share-input"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              rows={4}
              placeholder="直接粘贴京东、淘宝、拼多多或沙箱测试商品的分享文案或链接……"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 px-4 py-3 text-sm sm:text-base text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-teal-600 dark:focus:border-teal-400 focus:bg-white dark:focus:bg-slate-950 transition-colors resize-y"
            />

            {/* Real-time local link detection metadata (unboxed text, zero pills) */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
              <div className="flex items-center gap-2 min-w-0">
                {preview.count > 0 ? (
                  <span className="truncate">
                    已提取 <strong className="font-mono-num text-slate-800 dark:text-slate-200">{preview.count}</strong> 条候选链接
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono-num">{preview.domains.join(', ')}</span>
                  </span>
                ) : (
                  <span>支持中文分享文案自动抽取链接与多链接确认</span>
                )}
              </div>
              <span className="font-mono-num shrink-0">{inputText.length} / 2000</span>
            </div>

            <button
              type="submit"
              disabled={loading || !inputText.trim() || !isOnline}
              className="w-full min-h-[48px] px-6 py-3 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 dark:bg-teal-600 dark:hover:bg-teal-500 dark:disabled:bg-slate-800 text-white disabled:text-slate-500 dark:disabled:text-slate-500 text-sm sm:text-base font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>正在识别并转链…</span>
                </>
              ) : !isOnline ? (
                <span>离线不可转链</span>
              ) : (
                <>
                  <span>立即转链</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </>
              )}
            </button>

            {/* Quick verification examples */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500 dark:text-slate-400">
              <span>快速填入示例：</span>
              <button
                type="button"
                onClick={() => {
                  setInputText(SAMPLE_SANDBOX_TEXT);
                  setResult(null);
                }}
                className="text-teal-700 dark:text-teal-400 hover:underline py-1 cursor-pointer"
              >
                沙箱测试商品
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputText(SAMPLE_AMBIGUOUS_TEXT);
                  setResult(null);
                }}
                className="text-teal-700 dark:text-teal-400 hover:underline py-1 cursor-pointer"
              >
                多链接歧义选择
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputText(SAMPLE_JD_TEXT);
                  setResult(null);
                }}
                className="text-slate-600 dark:text-slate-300 hover:underline py-1 cursor-pointer"
              >
                京东商品链接
              </button>
            </div>
          </form>

          {/* Conversion Result Panel */}
          {result && result.ok && (
            <div
              aria-live="polite"
              className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-5"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-emerald-700 dark:text-emerald-400">
                    转链成功
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{result.platformName}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num">
                    {result.source === 'provider_api' ? '真实联盟 API' : 'sandbox_test（契约测试）'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num">{formatDateTime(result.convertedAt)}</span>
                </div>
                <h2 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {result.materialTitle || '专属推广链接已生成'}
                </h2>
              </div>

              <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-xs text-slate-500 dark:text-slate-400">专属推广链接</div>
                <div className="font-mono-num text-xs sm:text-sm text-slate-900 dark:text-slate-100 break-all select-all">
                  {result.promotionUrl}
                </div>
              </div>

              {/* Explicit primary actions: Copy & Open */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => triggerCopy('promo', result.promotionUrl)}
                  className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {copiedKey === 'promo' ? (
                    <>
                      <Check className="w-4 h-4" aria-hidden="true" />
                      <span>已复制推广链接</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" aria-hidden="true" />
                      <span>一键复制推广链接</span>
                    </>
                  )}
                </button>

                {isSafeHttpUrl(result.promotionUrl) && (
                  <a
                    href={result.promotionUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <ExternalLink className="w-4 h-4" aria-hidden="true" />
                    <span>显式打开链接</span>
                  </a>
                )}
              </div>

              {/* Honest commission estimation display (never fabricate 0) */}
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">预估佣金参考</span>
                  {result.estimatedCommission ? (
                    <span className="font-mono-num font-semibold text-slate-900 dark:text-slate-100">
                      {formatMinorCurrency(
                        result.estimatedCommission.amountMinor,
                        result.estimatedCommission.currency,
                        result.estimatedCommission.scale
                      )}
                      {result.estimatedCommission.rateBps !== null && (
                        <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">
                          ({(result.estimatedCommission.rateBps / 100).toFixed(2)}%)
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="text-slate-500 dark:text-slate-400">
                      平台接口未返回预估佣金
                    </span>
                  )}
                </div>
                {result.estimatedCommission?.basis && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {result.estimatedCommission.basis}
                  </p>
                )}
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  {result.notice}
                </p>
                <div className="text-xs font-mono-num text-slate-400 dark:text-slate-500">
                  记录编号 {result.conversionId}
                </div>
              </div>
            </div>
          )}

          {/* Ambiguous Input Picker (FR-01 deterministic selection) */}
          {result?.ok === false && result.code === 'AMBIGUOUS_INPUT' && result.candidates && (
            <div
              aria-live="polite"
              className="rounded-2xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800/70 p-5 sm:p-6 space-y-4"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-medium text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>检测到多个候选链接 · AMBIGUOUS_INPUT</span>
                </div>
                <p className="text-sm text-slate-700 dark:text-slate-300">{result.message}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">{result.nextStep}</p>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                {result.candidates.map((cand) => (
                  <button
                    key={cand.url}
                    type="button"
                    disabled={loading}
                    onClick={() => void runConvert(cand.url)}
                    className="w-full min-h-[56px] px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {cand.platformName || '未识别平台'}
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="font-mono-num">{cand.domain}</span>
                      </div>
                      <div className="font-mono-num text-xs sm:text-sm text-slate-900 dark:text-slate-100 truncate mt-0.5">
                        {cand.url}
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 shrink-0 text-teal-700 dark:text-teal-400" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Error & Honest Non-Promotional Fallback State */}
          {result?.ok === false && result.code !== 'AMBIGUOUS_INPUT' && (
            <div
              role="alert"
              className="rounded-2xl bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 p-5 sm:p-6 space-y-4"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-red-700 dark:text-red-400">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="font-medium">未能完成推广转链</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-num">{result.code}</span>
                </div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {result.message}
                </p>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {result.nextStep}
                </p>
              </div>

              {result.fallbackUrl && isSafeHttpUrl(result.fallbackUrl) && (
                <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    {result.fallbackNotice || '非推广链接：可直接访问原商品，不产生返佣。'}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <a
                      href={result.fallbackUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      <ExternalLink className="w-4 h-4" aria-hidden="true" />
                      <span>打开原链接（非推广链接）</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => void runConvert()}
                      className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-4 h-4" aria-hidden="true" />
                      <span>重试</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Secondary Sidebar (5 cols on desktop): Supported Providers & Local Recent History */}
        <aside className="lg:col-span-5 space-y-6">
          {/* Supported Platforms & Honest Capability Status */}
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                平台支持状态
              </h2>
              <button
                type="button"
                onClick={onNavigateShortcuts}
                className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline py-1 cursor-pointer whitespace-nowrap"
              >
                配置 iPhone 快捷指令
              </button>
            </div>

            {providersLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse"
                  />
                ))}
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {providers.map((p) => {
                  const status = verificationLabel(p.verificationState);
                  return (
                    <div key={p.id} className="py-3.5 first:pt-0 last:pb-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {p.name}
                        </span>
                        <span className={`text-xs font-medium ${status.className}`}>
                          {status.text}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num truncate">
                        {p.supportedDomains.slice(0, 4).join(' · ')}
                        {p.supportedDomains.length > 4 ? ' …' : ''}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Local Device Recent Conversions (Offline-capable, private to this browser) */}
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  本机最近转链
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  仅保存在当前浏览器本地，离线也可查看复制
                </p>
              </div>
              {recentHistory.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearLocalHistory}
                  aria-label="清空本机最近记录"
                  className="inline-flex items-center gap-1 min-h-[36px] px-2.5 text-xs text-slate-500 hover:text-red-600 dark:hover:text-red-400 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>清空</span>
                </button>
              )}
            </div>

            {recentHistory.length === 0 ? (
              <div className="py-6 text-center space-y-1.5">
                <Link2 className="w-5 h-5 mx-auto text-slate-400" aria-hidden="true" />
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  暂无本机转链记录
                </p>
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  成功转链后将自动缓存在本机，方便离线回溯
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {recentHistory.map((item) => (
                  <div
                    key={item.conversionId}
                    className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {item.materialTitle || item.promotionUrl}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5">
                        <span>{item.platformName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num">
                          {item.source === 'sandbox_test' ? '测试' : '真实'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num">{formatDateTime(item.convertedAt)}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => triggerCopy(item.conversionId, item.promotionUrl)}
                        aria-label="复制推广链接"
                        className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        {copiedKey === item.conversionId ? (
                          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                      </button>
                      {isSafeHttpUrl(item.promotionUrl) && (
                        <a
                          href={item.promotionUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="打开推广链接"
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                        >
                          <ExternalLink className="w-4 h-4" />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
