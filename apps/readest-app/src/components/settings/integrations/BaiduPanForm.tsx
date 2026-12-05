import clsx from 'clsx';
import React, { useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { isTauriAppPlatform } from '@/services/environment';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { openExternalUrlAsync } from '@/utils/open';
import type { BaiduPanSettings } from '@/types/settings';
import {
  buildBaiduPanAuth,
  baiduPanFetch,
} from '@/services/sync/providers/baidu/buildBaiduPanProvider';
import {
  pollBaiduDeviceAuth,
  startBaiduDeviceAuth,
  type BaiduDeviceAuthorization,
} from '@/services/sync/providers/baidu/connectBaiduPan';
import { isBaiduPanConfigured } from '@/services/sync/providers/baidu/baiduPanConfig';
import { Tips } from '../primitives';
import FileSyncForm from './FileSyncForm';
import { persistCloudProviderEnabled } from './cloudSync';

const primaryButtonClass = clsx(
  'btn btn-contrast',
  'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
  'focus-visible:ring-base-content/40 focus-visible:outline-hidden focus-visible:ring-2',
);
const disconnectButtonClass = clsx(
  'eink-bordered',
  'h-10 rounded-lg px-4 text-sm font-medium',
  'text-error hover:bg-error/10',
  'transition-colors duration-150',
  'focus-visible:ring-error/40 focus-visible:outline-hidden focus-visible:ring-2',
);

/**
 * Baidu Netdisk panel (LOCAL CUSTOMIZATION, not upstream).
 *
 * Sign-in uses Baidu's device-code flow: no redirect URI, no custom scheme,
 * no hosted callback. The user scans a QR code (or enters a short user code on
 * baidu.com) while Readest polls for the token. The refresh token is stored in
 * the OS keychain; only the account label lives in settings.
 */
const BaiduPanForm: React.FC = () => {
  const _ = useTranslation();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { envConfig } = useEnv();

  const stored = settings.baiduPan;
  const isActive = !!stored?.enabled;
  const isConfigured = !!stored?.accountLabel && isBaiduPanConfigured();
  const [isConnecting, setIsConnecting] = useState(false);
  const [deviceAuth, setDeviceAuth] = useState<BaiduDeviceAuthorization | null>(null);
  const cancelledRef = useRef(false);

  const persistBaidu = async (patch: Partial<BaiduPanSettings>) => {
    const latest = useSettingsStore.getState().settings;
    const next = { ...latest, baiduPan: { ...latest.baiduPan, ...patch } };
    setSettings(next);
    await saveSettings(envConfig, next);
  };

  const activate = async (accountLabel?: string) => {
    await persistCloudProviderEnabled(envConfig, 'baidu', true, (s) =>
      accountLabel === undefined ? s : { ...s, baiduPan: { ...s.baiduPan, accountLabel } },
    );
  };

  const handleConnect = async () => {
    if (isConnecting) return;
    if (!isBaiduPanConfigured()) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Baidu Netdisk credentials are not configured in this build.'),
      });
      return;
    }
    if (!isTauriAppPlatform()) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Baidu Netdisk sync is available in the desktop and mobile apps only.'),
      });
      return;
    }
    setIsConnecting(true);
    cancelledRef.current = false;
    try {
      const auth = await buildBaiduPanAuth();
      if (!auth) throw new Error('Secure token storage is unavailable');
      const device = await startBaiduDeviceAuth(baiduPanFetch());
      setDeviceAuth(device);
      const tokens = await pollBaiduDeviceAuth(device, baiduPanFetch(), () => cancelledRef.current);
      await auth.seed(tokens);
      const label = await auth.accountLabel();
      await activate(label ?? undefined);
      eventDispatcher.dispatch('toast', { type: 'info', message: _('Connected') });
    } catch (e) {
      const cancelled = e instanceof Error && e.message === 'Authorization cancelled';
      eventDispatcher.dispatch('toast', {
        type: cancelled ? 'info' : 'error',
        message: cancelled ? _('Authorization cancelled') : _('Failed to connect'),
      });
      console.warn('[baidu] connect failed', e);
    } finally {
      setDeviceAuth(null);
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    const auth = await buildBaiduPanAuth();
    if (auth) await auth.clear();
    await persistCloudProviderEnabled(envConfig, 'baidu', false, (s) => ({
      ...s,
      baiduPan: { ...s.baiduPan, accountLabel: undefined },
    }));
    eventDispatcher.dispatch('toast', { type: 'info', message: _('Disconnected') });
  };

  if (isActive) {
    return (
      <div className='space-y-5'>
        <FileSyncForm kind='baidu' stored={stored} persist={persistBaidu} categoryOptions />
        <div className='flex justify-end'>
          <button type='button' onClick={handleDisconnect} className={disconnectButtonClass}>
            {_('Disconnect')}
          </button>
        </div>
      </div>
    );
  }

  if (isConfigured) {
    return (
      <div className='space-y-5'>
        <Tips>
          <li>
            {_('Connected as {{account}}. Turn {{provider}} on to start syncing.', {
              account: stored.accountLabel,
              provider: 'Baidu Netdisk',
            })}
          </li>
        </Tips>
        <div className='flex justify-end gap-2'>
          <button type='button' onClick={handleDisconnect} className={disconnectButtonClass}>
            {_('Disconnect')}
          </button>
          <button type='button' onClick={() => activate()} className={primaryButtonClass}>
            {_('Use Baidu Netdisk')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className='space-y-5'>
      {deviceAuth && (
        <div className='eink-bordered border-base-200 bg-base-100 flex flex-col items-center gap-3 rounded-xl border p-4'>
          <p className='text-base-content/70 text-center text-sm'>
            {_('Scan the QR code with the Baidu app, or open the link and enter this code:')}
          </p>
          {deviceAuth.qrcodeUrl && (
            // eslint-disable-next-line @next/next/no-img-element -- remote QR image
            <img
              src={deviceAuth.qrcodeUrl}
              alt={_('Baidu authorization QR code')}
              className='h-40 w-40'
            />
          )}
          <p className='font-mono text-2xl tracking-widest select-all'>{deviceAuth.userCode}</p>
          <a
            href={deviceAuth.verificationUrl}
            target='_blank'
            rel='noreferrer'
            className='link link-primary text-sm'
            onClick={(e) => {
              // A bare anchor with target=_blank is a dead click inside the
              // Tauri webview (Android drops the new-window request outright),
              // so hand the URL to the system browser through the native side.
              e.preventDefault();
              void openExternalUrlAsync(deviceAuth.verificationUrl).catch((err) => {
                console.warn('[baidu] failed to open the authorization page', err);
                eventDispatcher.dispatch('toast', {
                  type: 'error',
                  message: _('Could not open the authorization page'),
                });
              });
            }}
          >
            {_('Open Baidu authorization page')}
          </a>
          <button
            type='button'
            onClick={() => {
              cancelledRef.current = true;
            }}
            className={disconnectButtonClass}
          >
            {_('Cancel')}
          </button>
        </div>
      )}
      <div className='flex justify-end pt-1'>
        <button
          type='button'
          onClick={handleConnect}
          disabled={isConnecting}
          className={clsx(primaryButtonClass, isConnecting && 'opacity-60')}
        >
          {isConnecting ? (
            <>
              <span className='loading loading-spinner loading-sm' />
              {_('Waiting for authorization…')}
            </>
          ) : (
            _('Connect')
          )}
        </button>
      </div>
      <Tips>
        <li>{_('Readest only accesses the /apps/Readest folder in your Baidu Netdisk.')}</li>
        <li>{_('Authorization expires periodically; reconnect when sync reports it.')}</li>
        {!isBaiduPanConfigured() && (
          <li>{_('Baidu Netdisk credentials are not configured in this build.')}</li>
        )}
      </Tips>
    </div>
  );
};

export default BaiduPanForm;
