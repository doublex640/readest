import clsx from 'clsx';
import React, { useMemo, useState } from 'react';
import {
  MdCheckCircle,
  MdDragIndicator,
  MdKeyboardArrowDown,
  MdOutlineRadioButtonUnchecked,
  MdRemoveCircle,
} from 'react-icons/md';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { useTTSReplaceStore } from '@/store/ttsReplaceStore';
import type { TTSReplaceGroup, TTSReplaceRule } from '@/types/book';
import Dialog from '@/components/Dialog';
import ReplaceTestRow from './ReplaceTestRow';
import GroupSelect from './GroupSelect';
import { applyRulesToText, compileReplaceRules } from '@/services/tts/replaceRules';

interface ReplaceRuleListProps {
  groups: TTSReplaceGroup[];
  rules: TTSReplaceRule[];
  lang: string;
}

const FormRow: React.FC<{
  label: string;
  children: React.ReactNode;
  className?: string;
}> = ({ label, children, className }) => (
  <div className={clsx('flex items-center gap-3 px-4 py-2.5', className)}>
    <span className='w-[96px] shrink-0 whitespace-nowrap text-sm'>{label}</span>
    <div className='flex min-w-0 flex-1 justify-end'>{children}</div>
  </div>
);

// Inline editor sits on a base-200 trough, so the hover wash steps up to
// base-300/60 to stay visible -- same chromeless rule as SettingsInput.
const inputClass = clsx(
  'input settings-content h-9 w-full min-w-0 rounded-md',
  'border-0! bg-transparent! pe-0! ps-2! text-end',
  'hover:bg-base-300/60! focus:bg-base-300/60!',
  'focus:border-0! focus:shadow-none! focus:outline-hidden! focus:ring-0!',
);

// The rename dialog body is base-100, so its wash uses base-200/60.
const renameInputClass = clsx(
  'input settings-content h-9 w-full rounded-md',
  'border-0! bg-transparent! px-2.5',
  'hover:bg-base-200/60! focus:bg-base-200/60!',
  'focus:border-0! focus:shadow-none! focus:outline-hidden! focus:ring-0!',
);

interface RuleDraft {
  name: string;
  groupId: string;
  pattern: string;
  replacement: string;
  isRegex: boolean;
  caseSensitive: boolean;
}

// Lock drag travel to the vertical axis — the lists are vertical, so any
// horizontal motion just lets the drag preview drift out from under the row.
const restrictToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });

// Clamp the drag preview to the list container so a row can't be dragged out.
const restrictToParentElement: Modifier = ({ containerNodeRect, draggingNodeRect, transform }) => {
  if (!draggingNodeRect || !containerNodeRect) return transform;
  const value = { ...transform };
  if (draggingNodeRect.top + transform.y < containerNodeRect.top) {
    value.y = containerNodeRect.top - draggingNodeRect.top;
  } else if (
    draggingNodeRect.bottom + transform.y >
    containerNodeRect.top + containerNodeRect.height
  ) {
    value.y = containerNodeRect.top + containerNodeRect.height - draggingNodeRect.bottom;
  }
  return value;
};

const dragModifiers: Modifier[] = [restrictToVerticalAxis, restrictToParentElement];

// Sortable chassis for one rule row (plus its inline editor): a left drag
// handle is the only drag-listener surface so the toggle/edit/delete controls
// stay clickable. The handle is hidden while the row is being edited, and the
// row's bottom border moves onto the chassis so `last:border-b-0` still works.
const SortableRuleRow: React.FC<{
  ruleId: string;
  editing: boolean;
  children: React.ReactNode;
}> = ({ ruleId, editing, children }) => {
  const _ = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: ruleId,
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={clsx('border-base-300/60 border-b last:border-b-0', isDragging && 'relative z-10')}
    >
      <div className='flex items-stretch'>
        {!editing && (
          <button
            type='button'
            className={clsx(
              'touch-target text-base-content/35 hover:text-base-content/70 flex w-7 shrink-0',
              'cursor-grab touch-none items-center justify-center active:cursor-grabbing',
            )}
            aria-label={_('Drag to reorder')}
            title={_('Drag to reorder')}
            {...attributes}
            {...listeners}
          >
            <MdDragIndicator className='h-4 w-4' />
          </button>
        )}
        <div className='min-w-0 flex-1'>{children}</div>
      </div>
    </div>
  );
};

const ReplaceRuleList: React.FC<ReplaceRuleListProps> = ({ groups, rules, lang }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const {
    updateRule,
    deleteRule,
    toggleRule,
    setGroupRulesEnabled,
    renameGroup,
    deleteGroup,
    reorderRules,
  } = useTTSReplaceStore();

  // dnd-kit sensors mirror the proofread rules list: a small pointer distance
  // gate avoids hijacking handle clicks, a touch delay gives mobile
  // long-press-to-drag, and the keyboard sensor makes reordering accessible.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [testText, setTestText] = useState('');
  const [renaming, setRenaming] = useState<TTSReplaceGroup | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [pendingDelete, setPendingDelete] = useState<TTSReplaceGroup | null>(null);

  const orderedGroups = useMemo(
    () =>
      [...groups].sort((a, b) => {
        // Ungrouped always sits last: it is the bucket for "no decision".
        if (!!a.system !== !!b.system) return a.system ? 1 : -1;
        return a.order - b.order;
      }),
    [groups],
  );

  const rulesOf = (groupId: string) =>
    rules.filter((rule) => rule.groupId === groupId).sort((a, b) => a.order - b.order);

  const toggleCollapsed = (groupId: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });

  const startEdit = (rule: TTSReplaceRule) => {
    setEditingId(rule.id);
    setTestText('');
    setDraft({
      name: rule.name,
      groupId: rule.groupId,
      pattern: rule.pattern,
      replacement: rule.replacement,
      isRegex: rule.isRegex,
      caseSensitive: rule.caseSensitive,
    });
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraft(null);
  };

  const draftResult = useMemo(() => {
    if (!draft || !testText) return '';
    const compiled = compileReplaceRules([
      {
        id: 'draft',
        groupId: draft.groupId,
        name: draft.name,
        pattern: draft.pattern,
        replacement: draft.replacement,
        isRegex: draft.isRegex,
        caseSensitive: draft.caseSensitive,
        enabled: true,
        order: 0,
      },
    ]);
    return applyRulesToText(testText, compiled);
  }, [draft, testText]);

  const saveEdit = () => {
    if (!editingId || !draft) return;
    const pattern = draft.pattern.trim();
    if (!pattern) {
      eventDispatcher.dispatch('toast', {
        type: 'warning',
        message: _('Find cannot be empty'),
        timeout: 3000,
      });
      return;
    }
    if (draft.isRegex) {
      try {
        new RegExp(pattern);
      } catch {
        eventDispatcher.dispatch('toast', {
          type: 'warning',
          message: _('Invalid regular expression'),
          timeout: 3000,
        });
        return;
      }
    }
    updateRule(envConfig, editingId, { ...draft, pattern });
    cancelEdit();
  };

  const ruleLabel = (rule: TTSReplaceRule) => rule.name.trim() || rule.pattern;

  const handleDragEnd = (event: DragEndEvent, groupId: string, groupRules: TTSReplaceRule[]) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = groupRules.map((rule) => rule.id);
    const fromIdx = ids.indexOf(String(active.id));
    const toIdx = ids.indexOf(String(over.id));
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = ids.splice(fromIdx, 1);
    if (!moved) return;
    ids.splice(toIdx, 0, moved);
    reorderRules(envConfig, groupId, ids);
  };

  return (
    <div className='flex flex-col gap-2'>
      {orderedGroups.map((group) => {
        const groupRules = rulesOf(group.id);
        const enabledCount = groupRules.filter((rule) => rule.enabled).length;
        const total = groupRules.length;
        const allEnabled = total > 0 && enabledCount === total;
        const someEnabled = enabledCount > 0 && enabledCount < total;
        const isCollapsed = collapsed.has(group.id);

        return (
          <div
            key={group.id}
            className='bg-base-100 eink-bordered border-base-300 rounded-lg border p-2.5'
            data-setting-id={`settings.tts.replace.group.${group.id}`}
          >
            <div
              className={clsx(
                'bg-base-200 flex cursor-pointer items-center gap-2 rounded-md px-3.5 py-2.5',
                !isCollapsed && total > 0 && 'mb-0',
              )}
              onClick={() => toggleCollapsed(group.id)}
              data-setting-id={`settings.tts.replace.groupHeader.${group.id}`}
            >
              <span className='settings-content truncate font-medium'>
                {group.system ? _('Ungrouped') : group.name}
              </span>
              <span className='text-base-content/50 shrink-0 text-xs'>
                {enabledCount}/{total}
              </span>
              <div className='flex-1' />
              {!group.system && (
                <>
                  <button
                    type='button'
                    title={_('Rename Group')}
                    onClick={(event) => {
                      event.stopPropagation();
                      setRenaming(group);
                      setRenameValue(group.name);
                    }}
                    className='text-base-content/60 hover:text-base-content flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150'
                  >
                    <svg
                      width='15'
                      height='15'
                      viewBox='0 0 24 24'
                      fill='none'
                      stroke='currentColor'
                      strokeWidth='1.8'
                      strokeLinecap='round'
                      strokeLinejoin='round'
                    >
                      <path d='M12 20h9' />
                      <path d='M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' />
                    </svg>
                  </button>
                  <button
                    type='button'
                    title={_('Delete Group')}
                    onClick={(event) => {
                      event.stopPropagation();
                      setPendingDelete(group);
                    }}
                    className='text-error hover:bg-error/10 flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150'
                  >
                    <svg
                      width='15'
                      height='15'
                      viewBox='0 0 24 24'
                      fill='none'
                      stroke='currentColor'
                      strokeWidth='1.8'
                      strokeLinecap='round'
                      strokeLinejoin='round'
                    >
                      <path d='M3 6h18' />
                      <path d='M8 6V4h8v2' />
                      <path d='M6 6l1 14h10l1-14' />
                      <path d='M10 11v5M14 11v5' />
                    </svg>
                  </button>
                </>
              )}
              <button
                type='button'
                title={
                  allEnabled
                    ? _('Disable all rules in this group')
                    : _('Enable all rules in this group')
                }
                disabled={total === 0}
                onClick={(event) => {
                  event.stopPropagation();
                  setGroupRulesEnabled(envConfig, group.id, !allEnabled);
                }}
                className={clsx(
                  'flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150',
                  total === 0 && 'opacity-40',
                  allEnabled || someEnabled
                    ? 'text-base-content'
                    : 'text-base-content/40 hover:text-base-content/70',
                )}
              >
                {allEnabled ? (
                  <MdCheckCircle className='h-4 w-4' />
                ) : someEnabled ? (
                  <MdRemoveCircle className='h-4 w-4' />
                ) : (
                  <MdOutlineRadioButtonUnchecked className='h-4 w-4' />
                )}
              </button>
              <MdKeyboardArrowDown
                className={clsx(
                  'h-4 w-4 shrink-0 transition-transform duration-150',
                  !isCollapsed && 'rotate-180',
                )}
              />
            </div>

            {!isCollapsed && (
              <div className='mt-2'>
                {groupRules.length === 0 && (
                  <div className='text-base-content/50 px-3.5 py-3 text-xs'>
                    {_('No rules in this group yet')}
                  </div>
                )}

                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  modifiers={dragModifiers}
                  onDragEnd={(event) => handleDragEnd(event, group.id, groupRules)}
                >
                  <SortableContext
                    items={groupRules.map((rule) => rule.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    {groupRules.map((rule) => (
                      <SortableRuleRow
                        key={rule.id}
                        ruleId={rule.id}
                        editing={editingId === rule.id}
                      >
                        <div
                          className='flex items-center gap-3 px-3.5 py-2.5'
                          data-setting-id={`settings.tts.replace.rule.${rule.id}`}
                        >
                          <span
                            className={clsx(
                              'settings-content min-w-0 flex-1 truncate',
                              !rule.enabled && 'text-base-content/40',
                            )}
                          >
                            {ruleLabel(rule)}
                          </span>
                          <input
                            type='checkbox'
                            className='toggle toggle-sm'
                            checked={rule.enabled}
                            onChange={() => toggleRule(envConfig, rule.id)}
                            aria-label={_('Enable rule')}
                          />
                          <button
                            type='button'
                            title={_('Edit')}
                            onClick={() => (editingId === rule.id ? cancelEdit() : startEdit(rule))}
                            className='text-base-content/60 hover:text-base-content flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150'
                          >
                            <svg
                              width='14'
                              height='14'
                              viewBox='0 0 24 24'
                              fill='none'
                              stroke='currentColor'
                              strokeWidth='1.8'
                              strokeLinecap='round'
                              strokeLinejoin='round'
                            >
                              <path d='M12 20h9' />
                              <path d='M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' />
                            </svg>
                          </button>
                          <button
                            type='button'
                            title={_('Delete')}
                            onClick={() => deleteRule(envConfig, rule.id)}
                            className='text-error hover:bg-error/10 flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150'
                          >
                            <svg
                              width='14'
                              height='14'
                              viewBox='0 0 24 24'
                              fill='none'
                              stroke='currentColor'
                              strokeWidth='1.8'
                              strokeLinecap='round'
                              strokeLinejoin='round'
                            >
                              <path d='M3 6h18' />
                              <path d='M8 6V4h8v2' />
                              <path d='M6 6l1 14h10l1-14' />
                              <path d='M10 11v5M14 11v5' />
                            </svg>
                          </button>
                        </div>

                        {editingId === rule.id && draft && (
                          <div className='bg-base-200 border-base-300 mx-3 mb-3 rounded-md border'>
                            <FormRow label={_('Name')}>
                              <input
                                className={inputClass}
                                value={draft.name}
                                data-setting-id='settings.tts.replace.editName'
                                spellCheck={false}
                                onChange={(event) =>
                                  setDraft({ ...draft, name: event.target.value })
                                }
                              />
                            </FormRow>
                            <FormRow label={_('Group')}>
                              <GroupSelect
                                value={draft.groupId}
                                groups={orderedGroups}
                                onChange={(nextGroupId) =>
                                  setDraft({ ...draft, groupId: nextGroupId })
                                }
                                surface='base-300'
                                dataSettingId='settings.tts.replace.editGroup'
                              />
                            </FormRow>
                            <FormRow label={_('Find')}>
                              <input
                                className={inputClass}
                                value={draft.pattern}
                                spellCheck={false}
                                onChange={(event) =>
                                  setDraft({ ...draft, pattern: event.target.value })
                                }
                              />
                            </FormRow>
                            <FormRow label={_('Replace with')}>
                              <input
                                className={inputClass}
                                value={draft.replacement}
                                spellCheck={false}
                                onChange={(event) =>
                                  setDraft({ ...draft, replacement: event.target.value })
                                }
                              />
                            </FormRow>
                            <div className='flex items-center gap-5 px-4 py-2.5'>
                              <label className='flex cursor-pointer items-center gap-2 text-sm'>
                                <span>{_('Regex')}</span>
                                <input
                                  type='checkbox'
                                  className='toggle toggle-sm'
                                  checked={draft.isRegex}
                                  onChange={(event) =>
                                    setDraft({ ...draft, isRegex: event.target.checked })
                                  }
                                />
                              </label>
                              <label className='flex cursor-pointer items-center gap-2 text-sm'>
                                <span>{_('Case sensitive')}</span>
                                <input
                                  type='checkbox'
                                  className='toggle toggle-sm'
                                  checked={draft.caseSensitive}
                                  onChange={(event) =>
                                    setDraft({ ...draft, caseSensitive: event.target.checked })
                                  }
                                />
                              </label>
                            </div>
                            <ReplaceTestRow
                              lang={lang}
                              text={testText}
                              onTextChange={setTestText}
                              result={draftResult}
                              surface='base-300'
                            />
                            <div className='flex gap-2 px-4 pb-2.5'>
                              <button
                                type='button'
                                className='btn btn-ghost btn-sm h-9 flex-1'
                                onClick={cancelEdit}
                              >
                                {_('Cancel')}
                              </button>
                              <button
                                type='button'
                                className='btn btn-contrast btn-sm h-9 flex-1'
                                onClick={saveEdit}
                              >
                                {_('Save')}
                              </button>
                            </div>
                          </div>
                        )}
                      </SortableRuleRow>
                    ))}
                  </SortableContext>
                </DndContext>
              </div>
            )}
          </div>
        );
      })}

      <Dialog
        id='tts_replace_rename_group'
        isOpen={!!renaming}
        title={_('Rename Group')}
        onClose={() => setRenaming(null)}
        boxClassName='sm:min-w-[380px]! sm:max-w-[420px]! sm:h-auto!'
      >
        <div className='p-4'>
          <input
            className={clsx(renameInputClass, 'mb-3')}
            value={renameValue}
            spellCheck={false}
            onChange={(event) => setRenameValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && renaming) {
                renameGroup(envConfig, renaming.id, renameValue);
                setRenaming(null);
              }
            }}
          />
          <div className='flex gap-2'>
            <button
              type='button'
              className='btn btn-ghost btn-sm h-9 flex-1'
              onClick={() => setRenaming(null)}
            >
              {_('Cancel')}
            </button>
            <button
              type='button'
              className='btn btn-contrast btn-sm h-9 flex-1'
              disabled={!renameValue.trim()}
              onClick={() => {
                if (!renaming) return;
                renameGroup(envConfig, renaming.id, renameValue);
                setRenaming(null);
              }}
            >
              {_('Save')}
            </button>
          </div>
        </div>
      </Dialog>

      <Dialog
        id='tts_replace_delete_group'
        isOpen={!!pendingDelete}
        title={_('Delete Group')}
        onClose={() => setPendingDelete(null)}
        boxClassName='sm:min-w-[420px]! sm:max-w-[460px]! sm:h-auto!'
      >
        <div className='p-4'>
          <p className='settings-content text-base-content/70 mb-4 leading-relaxed'>
            {_('This group has {{count}} rules. What should happen to them?', {
              count: pendingDelete ? rulesOf(pendingDelete.id).length : 0,
            })}
          </p>
          <div className='flex flex-col gap-2'>
            <button
              type='button'
              className='btn btn-sm h-10 justify-start'
              onClick={() => {
                if (!pendingDelete) return;
                deleteGroup(envConfig, pendingDelete.id, 'move');
                setPendingDelete(null);
              }}
            >
              {_('Move its rules to Ungrouped')}
            </button>
            <button
              type='button'
              className='btn btn-sm text-error h-10 justify-start'
              onClick={() => {
                if (!pendingDelete) return;
                deleteGroup(envConfig, pendingDelete.id, 'delete');
                setPendingDelete(null);
              }}
            >
              {_('Delete the group and its rules')}
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-sm h-10'
              onClick={() => setPendingDelete(null)}
            >
              {_('Cancel')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
};

export default ReplaceRuleList;
