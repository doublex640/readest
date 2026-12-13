import clsx from 'clsx';
import React, { useState } from 'react';
import { MdVisibility, MdVisibilityOff } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { checkConnection, normalizeRootPath } from '@/services/sync/providers/webdav/client';
import { buildWebDAVConnectSettings } from '@/services/sync/providers/webdav/connectSettings';
import { isNutstoreDavUrl, NUTSTORE_DAV_URL } from '@/services/sync/providers/webdav/webProxy';
import { SectionTitle, Tips } from '../primitives';
import { formatConnectError } from './WebDAVForm';
import FileSyncForm from './FileSyncForm';
import WebDAVBrowsePane from './WebDAVBrowsePane';
import { persistCloudProviderEnabled } from './cloudSync';

/**
 * Nutstore (坚果云) provider panel. The endpoint is fixed, so the form only
 * asks for the account email, the **app password** (never the account login
 * password) and an optional remote root. Everything below the form — the sync
 * controls, the remote browser and the transport — is shared with WebDAV.
 *
 * Nutstore owns its own settings slice, so connecting here never overwrites a
 * generic WebDAV server's credentials. If both point at Nutstore they would,
 * however, write into the same `/Readest` subtree; the warning below makes that
 * explicit rather than silently letting the two passes fight over the index.
 */
const NutstoreForm: React.FC = () => {
  const _ = useTranslation();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { envConfig } = useEnv();

  const stored = settings.nutstore;
  const isActive = !!stored?.enabled;
  const webdavAlsoTargetsNutstore = isNutstoreDavUrl(settings.webdav?.serverUrl ?? '');

  const [username, setUsername] = useState(stored?.username || '');
  const [password, setPassword] = useState(stored?.password || '');
  const [rootPath, setRootPath] = useState(stored?.rootPath || '/');
  const [isConnecting, setIsConnecting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const handleConnect = async () => {
    if (!username || !password) return;
    setIsConnecting(true);
    // Trim before use: a pasted app password routinely carries a trailing
    // space or newline, and Nutstore answers a mangled password with a bare
    // 401 (no hint about which field is wrong).
    const account = username.trim();
    const secret = password.trim();
    const normalizedRoot = normalizeRootPath(rootPath.trim());
    // Always use the pinned endpoint, never a value from a stale settings file:
    // the browser relay only allows this exact host.
    const result = await checkConnection(
      { serverUrl: NUTSTORE_DAV_URL, username: account, password: secret },
      normalizedRoot,
    );
    if (!result.success) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: `${_('Failed to connect')}: ${formatConnectError(_, result)}`,
      });
      setIsConnecting(false);
      return;
    }
    await persistCloudProviderEnabled(envConfig, 'nutstore', true, (s) => ({
      ...s,
      nutstore: buildWebDAVConnectSettings(s.nutstore, {
        serverUrl: NUTSTORE_DAV_URL,
        username: account,
        password: secret,
        rootPath: normalizedRoot,
      }),
    }));
    setIsConnecting(false);
    eventDispatcher.dispatch('toast', { type: 'info', message: _('Connected') });
  };

  const handleDisconnect = async () => {
    // Credentials stay so a later reconnect is one click.
    await persistCloudProviderEnabled(envConfig, 'nutstore', false);
    setShowPassword(false);
    eventDispatcher.dispatch('toast', { type: 'info', message: _('Disconnected') });
  };

  const persistNutstore = async (patch: Partial<typeof stored>) => {
    const latest = useSettingsStore.getState().settings;
    const next = { ...latest, nutstore: { ...latest.nutstore, ...patch } };
    setSettings(next);
    await saveSettings(envConfig, next);
  };

  const notes = (
    <Tips>
      <li>{_('Use an app password, not your Nutstore account password.')}</li>
      <li>{_('Ask on conflict only applies to manual syncs started here.')}</li>
      {/* Moved up from the provider wrapper: it used to sit in a second tips
          block *below* the disconnect button, so the panel read as two
          separate footnote sections split by an action. One block, one place
          to look, and the button stays last. */}
      {isActive && (
        <li>
          {_(
            'App settings, reading statistics, and dictionaries still sync through your Readest account while signed in.',
          )}
        </li>
      )}
      {webdavAlsoTargetsNutstore && (
        <li>
          {_(
            'This server is also configured in WebDAV. Both providers would write to the same folder.',
          )}
        </li>
      )}
    </Tips>
  );

  if (isActive) {
    return (
      <div className='space-y-5'>
        <FileSyncForm kind='nutstore' stored={stored} persist={persistNutstore} categoryOptions />
        <WebDAVBrowsePane settings={stored} onUpdateSettings={persistNutstore} />
        {notes}
        <div className='flex justify-end'>
          <button
            type='button'
            onClick={handleDisconnect}
            className={clsx(
              'eink-bordered',
              'h-10 rounded-lg px-4 text-sm font-medium',
              'text-error hover:bg-error/10',
              'transition-colors duration-150',
              'focus-visible:ring-error/40 focus-visible:outline-hidden focus-visible:ring-2',
            )}
          >
            {_('Disconnect')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      className='space-y-4'
      onSubmit={(e) => {
        e.preventDefault();
        handleConnect();
      }}
    >
      {notes}

      <div className='space-y-1.5'>
        <SectionTitle as='label' htmlFor='nutstore-username' className='block'>
          {_('Username')}
        </SectionTitle>
        <input
          id='nutstore-username'
          type='text'
          placeholder={_('Your Username')}
          className='input eink-bordered h-11 w-full text-sm focus:outline-hidden'
          spellCheck='false'
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete='username'
        />
      </div>

      <div className='space-y-1.5'>
        <SectionTitle as='label' htmlFor='nutstore-password' className='block'>
          {_('Password')}
        </SectionTitle>
        <div className='relative'>
          <input
            id='nutstore-password'
            type={showPassword ? 'text' : 'password'}
            placeholder={_('Your Password')}
            className='input eink-bordered h-11 w-full pe-11 text-sm focus:outline-hidden'
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            // Not `current-password`: this field wants a Nutstore *app*
            // password, and autofill would happily substitute the account
            // password and produce an opaque 401.
            autoComplete='off'
            spellCheck='false'
          />
          <button
            type='button'
            onClick={() => setShowPassword((v) => !v)}
            className={clsx(
              'absolute end-2 top-1/2 -translate-y-1/2',
              'flex h-8 w-8 items-center justify-center rounded-sm',
              'text-base-content/60 hover:text-base-content',
              'hover:bg-base-200/60 transition-colors duration-150',
              'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
            )}
            aria-label={showPassword ? _('Hide password') : _('Show password')}
            title={showPassword ? _('Hide password') : _('Show password')}
            tabIndex={-1}
          >
            {showPassword ? (
              <MdVisibilityOff className='h-4 w-4' />
            ) : (
              <MdVisibility className='h-4 w-4' />
            )}
          </button>
        </div>
      </div>

      <div className='space-y-1.5'>
        <SectionTitle as='label' htmlFor='nutstore-root' className='block'>
          {_('Root Directory')}
        </SectionTitle>
        <input
          id='nutstore-root'
          type='text'
          placeholder='/'
          dir='ltr'
          className='input eink-bordered h-11 w-full text-sm focus:outline-hidden rtl:text-right'
          spellCheck='false'
          value={rootPath}
          onChange={(e) => setRootPath(e.target.value)}
        />
      </div>

      <div className='flex justify-end pt-1'>
        <button
          type='submit'
          disabled={isConnecting || !username || !password}
          className={clsx(
            'btn btn-contrast',
            'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
            'focus-visible:ring-base-content/40 focus-visible:outline-hidden focus-visible:ring-2',
            isConnecting && 'opacity-60',
          )}
        >
          {isConnecting ? <span className='loading loading-spinner loading-sm' /> : _('Connect')}
        </button>
      </div>
    </form>
  );
};

export default NutstoreForm;
