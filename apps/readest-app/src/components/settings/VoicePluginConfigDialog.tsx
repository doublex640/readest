import React, { useState } from 'react';
import { MdLogin } from 'react-icons/md';
import ModalPortal from '@/components/ModalPortal';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { readPluginConfig, writePluginConfig } from '@/services/tts/voicePlugin/configStore';
import { signInForVoicePlugin } from '@/services/tts/voicePlugin/pluginLogin';
import type { VoicePluginConfigField, VoicePluginRecord } from '@/services/tts/voicePlugin/types';

interface VoicePluginConfigDialogProps {
  plugin: VoicePluginRecord;
  fields: VoicePluginConfigField[];
  onClose: () => void;
  onSaved: () => void;
}

// Every declared setting starts at what the user saved, else the manifest's
// default. Nothing is written until Save, so closing the sheet discards edits.
const initialValues = (id: string, fields: VoicePluginConfigField[]): Record<string, string> => {
  const stored = readPluginConfig(id);
  const out: Record<string, string> = {};
  for (const field of fields) out[field.key] = stored[field.key] ?? field.default ?? '';
  return out;
};

/**
 * The settings sheet behind the engine card's menu. Fields come from the
 * package's manifest, not from the engine object, so it still opens when the
 * package fails to load — the state in which a stale login cookie is the most
 * likely cause.
 */
const VoicePluginConfigDialog: React.FC<VoicePluginConfigDialogProps> = ({
  plugin,
  fields,
  onClose,
  onSaved,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [values, setValues] = useState<Record<string, string>>(() =>
    initialValues(plugin.id, fields),
  );
  // Key of the field whose sign-in is running; a second click is ignored.
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [error, setError] = useState('');

  // The field a sign-in fills. Packages that authenticate a web session declare
  // exactly one; if a future package declares several, the first wins and the
  // hint text says which.
  const signInField = fields.find((field) => !!field.loginUrl);

  const update = (key: string, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setError('');
  };

  const handleSignIn = async (field: VoicePluginConfigField) => {
    if (!field.loginUrl || signingIn) return;
    setSigningIn(field.key);
    setError('');
    try {
      const { cookie, debug } = await signInForVoicePlugin({
        loginUrl: field.loginUrl,
        _,
        isEink: !!appService?.isEink,
      });
      if (!cookie) {
        // The trailing counts say whether the jar was empty or the domain
        // lookup missed it, which is what a bug report needs.
        setError(
          `${_('Nothing was captured. Sign in, then close the browser window.')}${
            debug ? ` [${debug}]` : ''
          }`,
        );
        return;
      }
      update(field.key, cookie);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSigningIn(null);
    }
  };

  const handleSave = () => {
    writePluginConfig(plugin.id, values);
    onSaved();
  };

  return (
    <ModalPortal>
      {/* daisyUI 5 keeps `.modal-box` at opacity 0 / scale .95 unless it
          sits inside an open `.modal` — without the dialog wrapper the box
          lays out but never paints (see KeyboardShortcutsSettings). */}
      <dialog className='modal modal-open' aria-modal='true'>
        <div className='modal-box max-w-lg'>
          <div className='flex items-start justify-between gap-3'>
            <div className='min-w-0'>
              <h3 className='text-base font-semibold'>{plugin.name}</h3>
              <p className='text-base-content/60 mt-1 text-xs'>
                {_('Engine Settings')} · v{plugin.version}
              </p>
            </div>
            {signInField && (
              <button
                type='button'
                className='btn btn-primary btn-xs shrink-0 gap-1'
                disabled={!!signingIn}
                onClick={() => void handleSignIn(signInField)}
              >
                <MdLogin className='h-3.5 w-3.5' />
                {signingIn ? _('Signing in...') : _('Sign in')}
              </button>
            )}
          </div>

          {fields.length === 0 && (
            <p className='text-base-content/60 mt-4 text-sm'>
              {_('This engine does not declare any settings.')}
            </p>
          )}

          {fields.map((field) => {
            const value = values[field.key] ?? '';
            const multiline = field.multiline || (field.type === 'secret' && field.multiline);
            return (
              <div key={field.key} className='mt-4'>
                <label className='text-sm font-medium' htmlFor={`plugin-config-${field.key}`}>
                  {field.label}
                  {field.required && <span className='text-error'> *</span>}
                </label>

                {field.type === 'select' ? (
                  <select
                    id={`plugin-config-${field.key}`}
                    className='select select-sm mt-1 w-full'
                    value={value}
                    onChange={(event) => update(field.key, event.target.value)}
                  >
                    {(field.options ?? []).map(([option, label]) => (
                      <option key={option} value={option}>
                        {label}
                      </option>
                    ))}
                  </select>
                ) : multiline ? (
                  <textarea
                    id={`plugin-config-${field.key}`}
                    className='textarea eink-bordered border-base-300 bg-base-100 mt-1 w-full rounded-lg border text-sm'
                    rows={4}
                    value={value}
                    placeholder={field.placeholder}
                    spellCheck={false}
                    onChange={(event) => update(field.key, event.target.value)}
                  />
                ) : (
                  <input
                    id={`plugin-config-${field.key}`}
                    className='input input-sm mt-1 w-full'
                    type={
                      field.type === 'secret'
                        ? 'password'
                        : field.type === 'number'
                          ? 'number'
                          : 'text'
                    }
                    value={value}
                    placeholder={field.placeholder}
                    spellCheck={false}
                    autoComplete='off'
                    onChange={(event) => update(field.key, event.target.value)}
                  />
                )}

                {field.hint && (
                  <p className='text-base-content/60 mt-1 text-xs whitespace-pre-line'>
                    {field.hint}
                  </p>
                )}
              </div>
            );
          })}

          {error && <p className='text-error mt-3 text-sm'>{error}</p>}

          <div className='modal-action'>
            <button type='button' className='btn btn-ghost btn-sm' onClick={onClose}>
              {_('Cancel')}
            </button>
            <button type='button' className='btn btn-primary btn-sm' onClick={handleSave}>
              {_('Save')}
            </button>
          </div>
        </div>
        <button
          type='button'
          aria-label={_('Close')}
          className='modal-backdrop'
          onClick={onClose}
        />
      </dialog>
    </ModalPortal>
  );
};

export default VoicePluginConfigDialog;
