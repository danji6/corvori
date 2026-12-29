import { OperationPromptList } from '@/components/chat/prompts/operation-prompt-list'
import { ReminderPromptList } from '@/components/chat/prompts/reminder-prompt-list'
import { md } from '@/components/markdown'
import { RippleButton, SettingsList } from '@/components/ui'
import { useView } from '@/hooks/view'
import { createDefaultCompactionPrompts, createDefaultImpersonationPrompts, createDefaultRewordPrompts, DEFAULT_SUMMARY_PREAMBLE } from '@cv/convex/model/defaults'
import { lazy, Suspense } from 'react'
import type { Control } from 'react-hook-form'
import { Controller } from 'react-hook-form'

import { LibraryPromptList } from './library-prompt-list'
import type { SettingsFormValues } from './settings-schema'

const TextPromptEditor = lazy(() =>
  import('@/components/chat/prompts/text-prompt-editor').then((module) => ({
    default: module.TextPromptEditor,
  }))
)

type BehaviorSettingsProps = {
  control: Control<SettingsFormValues>
}

export function BehaviorSettings({ control }: BehaviorSettingsProps) {
  const summaryPreambleView = useView('summary-preamble')

  return (
    <SettingsList className='pb-4'>
      <Controller
        control={control}
        name='invertSend'
        render={({ field }) => (
          <SettingsList.Switch
            label='Invert send'
            description={field.value
              ? 'Shift+Enter sends and Enter inserts a line break.'
              : 'Enter sends and Shift+Enter inserts a line break.'}
            checked={field.value}
            onCheckedChange={field.onChange}
          />
        )}
      />

      <Controller
        control={control}
        name='scrollMode'
        render={({ field }) => (
          <SettingsList.Select
            unclickable
            unhoverable
            label='Scroll mode'
            description={field.value === 'follow'
              ? 'Automatically scroll to follow the response as it streams in.'
              : 'Scroll the response into view to fill the viewport.'}
            value={field.value}
            onValueChange={(v) => field.onChange(v || 'follow')}
          >
            <SettingsList.Select.Item value='follow'>
              Follow
            </SettingsList.Select.Item>
            <SettingsList.Select.Item value='into-view'>
              Into View
            </SettingsList.Select.Item>
          </SettingsList.Select>
        )}
      />

      <Controller
        control={control}
        name='mathMode'
        render={({ field }) => (
          <SettingsList.Select
            unclickable
            unhoverable
            label='Math rendering'
            description={field.value === 'off'
              ? 'Math formulae are not rendered.'
              : field.value === 'double'
              ? 'Only $$…$$ renders as math.'
              : 'Both $…$ and $$…$$ render as math.'}
            value={field.value}
            onValueChange={field.onChange}
          >
            <SettingsList.Select.Item value='off'>Off</SettingsList.Select.Item>
            <SettingsList.Select.Item value='single'>
              Single ($…$)
            </SettingsList.Select.Item>
            <SettingsList.Select.Item value='double'>
              Double ($$…$$)
            </SettingsList.Select.Item>
          </SettingsList.Select>
        )}
      />

      <SettingsList.Item
        unclickable
        unhoverable
        orientation='vertical'
        label='Prompt library'
        description='A library of prompts that can be reused across agents.'
        help={md`
          The prompt library lets you share prompts across multiple agents.
          Editing a prompt here updates it for every agent using it.`}
      >
        <Controller
          control={control}
          name='libraryPrompts'
          render={({ field }) => (
            <LibraryPromptList
              prompts={field.value}
              onChange={field.onChange}
            />
          )}
        />
      </SettingsList.Item>

      <SettingsList.Item
        unclickable
        unhoverable
        orientation='vertical'
        label='Reminder library'
        description='A library of reminders that can be reused across agents.'
        help={md`
          Reminders are messages that fire at set intervals. They can be used to
          help a model stay on track by reminding it of important instructions.`}
      >
        <Controller
          control={control}
          name='libraryReminders'
          render={({ field }) => (
            <ReminderPromptList
              reminders={field.value}
              onChange={field.onChange}
              showEnabledSwitch={false}
            />
          )}
        />
      </SettingsList.Item>

      <SettingsList.Item
        unclickable
        unhoverable
        orientation='vertical'
        label='Compaction prompts'
        description='Prompts used when compacting conversation history.'
        help={md`
          Compaction can keep a session going after the model exceeds its context
          limit. This is done by instructing the model to generate a summary
          of the conversation so far and starting over by omitting earlier messages.
          These are the prompts that will be used for the compaction task.`}
      >
        <Controller
          control={control}
          name='compactionPrompts'
          render={({ field }) => (
            <OperationPromptList
              prompts={field.value}
              onChange={field.onChange}
              kind='compaction'
              createDefaults={createDefaultCompactionPrompts}
            />
          )}
        />
      </SettingsList.Item>

      <Controller
        control={control}
        name='summaryPreamble'
        render={({ field }) => (
          <SettingsList.Item
            unclickable
            unhoverable
            label='Summary preamble'
            description='A prompt that precedes the summary text.'
            help={md`
              This prompt is placed above the summary text to instruct the agent
              to resume the task. Leave blank to omit it.`}
          >
            <RippleButton
              variant='input'
              onClick={() => summaryPreambleView.open()}
            >
              Change
            </RippleButton>
            {summaryPreambleView.active && (
              <Suspense fallback={null}>
                <TextPromptEditor
                  title='Summary preamble'
                  value={field.value}
                  defaultValue={DEFAULT_SUMMARY_PREAMBLE}
                  fullscreenId='summary-preamble'
                  placeholder='Write your summary preamble…'
                  resetTitle='Reset summary preamble?'
                  resetDescription='This will replace your current summary preamble with the default preamble.'
                  onSave={field.onChange}
                  onClose={summaryPreambleView.close}
                />
              </Suspense>
            )}
          </SettingsList.Item>
        )}
      />

      <SettingsList.Item
        unclickable
        unhoverable
        orientation='vertical'
        label='Impersonation prompts'
        description='Prompts used when the agent sends a message on your behalf.'
        help={md`
          You can ask your agent to impersonate you with these instructions by
          sending the \`\\impersonate\` command.`}
      >
        <Controller
          control={control}
          name='impersonationPrompts'
          render={({ field }) => (
            <OperationPromptList
              prompts={field.value}
              onChange={field.onChange}
              kind='impersonation'
              createDefaults={createDefaultImpersonationPrompts}
            />
          )}
        />
      </SettingsList.Item>

      <SettingsList.Item
        unclickable
        unhoverable
        orientation='vertical'
        label='Reword prompts'
        description='Prompts used when rewriting selected message text.'
        help={md`
          These instructions are appended before the selected passage and your
          rewrite request when using the Reword action.`}
      >
        <Controller
          control={control}
          name='rewordPrompts'
          render={({ field }) => (
            <OperationPromptList
              prompts={field.value}
              onChange={field.onChange}
              kind='reword'
              createDefaults={createDefaultRewordPrompts}
            />
          )}
        />
      </SettingsList.Item>
    </SettingsList>
  )
}
