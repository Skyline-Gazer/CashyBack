import {Check, Copy, Play, Smartphone, Terminal} from 'lucide-react';
import React, {useState} from 'react';
import {copyToClipboard} from '../lib/format';
import {PWAInstallButton} from './PWAInstallButton';

export const ShortcutsGuideView: React.FC = () => {
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-cashback-domain';
  const endpoint = `${origin}/api/v1/convert`;
  const jsonTemplate = JSON.stringify({text: '快捷指令输入'}, null, 2);
  const curlCommand = `curl -sS -X POST "${endpoint}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"text":"https://demo-mall.example/item/10086"}'`;

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [probeOutput, setProbeOutput] = useState<string | null>(null);

  const handleCopy = async (id: string, value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((p) => (p === id ? null : p)), 2000);
    }
  };

  const runLiveTest = async () => {
    setTesting(true);
    setProbeOutput(null);
    try {
      const resp = await fetch('/api/v1/convert', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({text: 'https://demo-mall.example/item/10086'}),
      });
      const json = await resp.json();
      setProbeOutput(JSON.stringify(json, null, 2));
    } catch {
      setProbeOutput('请求失败：当前可能处于离线状态或服务暂不可用。');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            iPhone 快捷指令与 PWA 安装
          </h1>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed">
            遵循「分享 → 选择快捷指令 → 复制/打开」的最短操作链：在购物 App 点击分享即可直连本服务完成转链，无需先切回浏览器。
          </p>
        </div>
        <PWAInstallButton variant="primary" alwaysShowGuideFallback />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* 4-step Apple Shortcuts Setup */}
        <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-6">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-teal-700 dark:text-teal-400" aria-hidden="true" />
            <h2 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-slate-100">
              Apple 快捷指令 4 步编排
            </h2>
          </div>

          <ol className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            <li className="py-4 first:pt-0 space-y-1">
              <div className="font-medium text-slate-900 dark:text-slate-100">
                01. 开启共享表单接收
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                在 iPhone「快捷指令」App 新建指令，打开详细信息中的「在共享表单中显示」，接收类型勾选「URL」和「文本」。
              </p>
            </li>
            <li className="py-4 space-y-2">
              <div className="font-medium text-slate-900 dark:text-slate-100">
                02. 添加「获取 URL 内容」动作
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                方法选 <span className="font-mono-num text-slate-900 dark:text-slate-100">POST</span>，请求体选{' '}
                <span className="font-mono-num text-slate-900 dark:text-slate-100">JSON</span>，添加文本字段{' '}
                <span className="font-mono-num text-slate-900 dark:text-slate-100">text</span> 并填入变量「快捷指令输入」，URL 填写下方地址：
              </p>
              <div className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5">
                <code className="font-mono-num text-xs text-slate-800 dark:text-slate-200 truncate">
                  {endpoint}
                </code>
                <button
                  type="button"
                  onClick={() => handleCopy('endpoint', endpoint)}
                  className="inline-flex items-center gap-1 min-h-[36px] px-2.5 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-slate-200/60 dark:hover:bg-slate-800 rounded-lg transition-colors shrink-0 cursor-pointer"
                >
                  {copiedId === 'endpoint' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedId === 'endpoint' ? '已复制' : '复制'}</span>
                </button>
              </div>
            </li>
            <li className="py-4 space-y-1">
              <div className="font-medium text-slate-900 dark:text-slate-100">
                03. 解析返回的推广链接
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                添加「获取词典值」，键名填写{' '}
                <span className="font-mono-num text-slate-900 dark:text-slate-100">promotionUrl</span>。若结果为空，可再读取{' '}
                <span className="font-mono-num text-slate-900 dark:text-slate-100">message</span> 与{' '}
                <span className="font-mono-num text-slate-900 dark:text-slate-100">fallbackUrl</span> 作为失败提示。
              </p>
            </li>
            <li className="py-4 last:pb-0 space-y-1">
              <div className="font-medium text-slate-900 dark:text-slate-100">
                04. 拷贝至剪贴板并显式确认打开
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                将获取到的 <span className="font-mono-num">promotionUrl</span> 拷贝至剪贴板并弹出通知，由你手动点击确认是否打开购物 App（遵循不隐形劫持跳转的原则）。
              </p>
            </li>
          </ol>
        </section>

        {/* Request Template & Live API Probe */}
        <section className="lg:col-span-5 space-y-6">
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-teal-700 dark:text-teal-400" aria-hidden="true" />
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  请求体与 cURL 模板
                </h2>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('curl', curlCommand)}
                className="inline-flex items-center gap-1 min-h-[36px] px-2.5 text-xs font-medium text-teal-700 dark:text-teal-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
              >
                {copiedId === 'curl' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedId === 'curl' ? '已复制 cURL' : '复制 cURL'}</span>
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-xs text-slate-500 dark:text-slate-400">JSON Body 契约</div>
              <pre className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3.5 font-mono-num text-xs text-slate-800 dark:text-slate-200 overflow-x-auto">
                {jsonTemplate}
              </pre>
            </div>

            <div className="space-y-2">
              <div className="text-xs text-slate-500 dark:text-slate-400">终端联调命令</div>
              <pre className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3.5 font-mono-num text-xs text-slate-800 dark:text-slate-200 overflow-x-auto">
                {curlCommand}
              </pre>
            </div>

            <button
              type="button"
              onClick={runLiveTest}
              disabled={testing}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
            >
              <Play className="w-4 h-4" aria-hidden="true" />
              <span>{testing ? '正在请求转链接口…' : '在线发送沙箱测试请求'}</span>
            </button>

            {probeOutput && (
              <div className="space-y-1.5 pt-2">
                <div className="text-xs text-slate-500 dark:text-slate-400">实时 API 响应</div>
                <pre className="rounded-xl bg-slate-950 text-slate-100 p-3.5 font-mono-num text-xs overflow-x-auto max-h-64">
                  {probeOutput}
                </pre>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
