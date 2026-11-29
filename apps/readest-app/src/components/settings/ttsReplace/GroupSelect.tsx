import clsx from 'clsx';
import React from 'react';
import { MdKeyboardArrowDown } from 'react-icons/md';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import { useTranslation } from '@/hooks/useTranslation';
import type { TTSReplaceGroup } from '@/types/book';

interface GroupSelectProps {
  value: string;
  groups: TTSReplaceGroup[];
  onChange: (groupId: string) => void;
  /** Surface the closed box sits on, so it reads as the input above/below it. */
  surface?: 'base-100' | 'base-200' | 'base-300';
  dataSettingId?: string;
}

/**
 * Group picker for the replace-rule forms.
 *
 * A native `<select>` renders its option list in a popup the WebView anchors to
 * the window's top-left corner here (it is not positioned against the control),
 * which lands the list on top of the library grid. So this is the app's own
 * Dropdown menu, wearing the input row's box: same height, same radius, chevron
 * where the select's arrow sat.
 *
 * The system group has no name of its own in storage — it is shown through
 * `_('Ungrouped')` so the label follows the interface language.
 */
const GroupSelect: React.FC<GroupSelectProps> = ({
  value,
  groups,
  onChange,
  surface = 'base-200',
  dataSettingId,
}) => {
  const _ = useTranslation();
  const current = groups.find((group) => group.id === value);
  const label = current ? (current.system ? _('Ungrouped') : current.name) : _('Ungrouped');

  return (
    <div data-setting-id={dataSettingId}>
      <Dropdown
        label={_('Group')}
        className='dropdown-bottom w-full'
        // Dropdown wraps the trigger in its own `relative` box; both have to be
        // full width or the control shrinks to its label and the menu with it.
        containerClassName='w-full [&>div]:w-full'
        buttonClassName={clsx(
          'btn h-9 min-h-9 w-full justify-between gap-2 rounded-md border-0 px-2.5',
          'text-sm font-normal normal-case shadow-none',
          surface === 'base-100'
            ? 'bg-base-100 hover:bg-base-100'
            : 'bg-base-200 hover:bg-base-200',
        )}
        toggleButton={
          <>
            <span className='truncate'>{label}</span>
            <MdKeyboardArrowDown role='none' className='text-base-content/60 h-4 w-4 shrink-0' />
          </>
        }
      >
        <Menu className='dropdown-content no-triangle border-base-300 z-20 mt-1 min-w-full rounded-lg border shadow-lg'>
          {groups.map((group) => (
            <MenuItem
              key={group.id}
              noIcon
              transient
              label={group.system ? _('Ungrouped') : group.name}
              toggled={group.id === value}
              onClick={() => onChange(group.id)}
            />
          ))}
        </Menu>
      </Dropdown>
    </div>
  );
};

export default GroupSelect;
