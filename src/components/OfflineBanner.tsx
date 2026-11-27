import {WifiOff} from 'lucide-react';
import React from 'react';
import {useOnlineStatus} from '../hooks/usePWAInstall';

export const OfflineBanner: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200"
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex items-center gap-2.5 text-sm">
        <WifiOff className="w-4 h-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden="true" />
        <span>
          当前处于离线状态：无法调用在线联盟 API 进行转链，下方仍可查看并复制本机最近的转链记录。
        </span>
      </div>
    </div>
  );
};
