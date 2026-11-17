import React from 'react';

/**
 * Nutstore (坚果云) has no react-icons glyph. A cloud with an upload arrow
 * keeps the row visually consistent with Readest Cloud / WebDAV while staying
 * distinct from both. Accepts `className` so `CloudProviderRow` and the Data
 * Flow page can size it exactly like the icon components they already use.
 */
const NutstoreIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox='0 0 24 24'
    fill='none'
    stroke='currentColor'
    strokeWidth={1.7}
    strokeLinecap='round'
    strokeLinejoin='round'
    className={className}
    aria-hidden='true'
  >
    <path d='M6.6 18.2h10.1a3.6 3.6 0 0 0 .4-7.18 5.6 5.6 0 0 0-10.7-1.1 4 4 0 0 0 .2 8.28Z' />
    <path d='M12 15.4V9.6m0 0-2.2 2.2M12 9.6l2.2 2.2' />
  </svg>
);

export default NutstoreIcon;
