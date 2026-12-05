import { useId, useState } from 'react'
import { channelPlatform, type AgentProfile, type AgentWork as Work } from '@antumi/protocol'
import { useChannels } from '../channels'
import { useNow } from '../usage-format'
import { t } from '../i18n'
import { ChannelRequests, channelStateText } from './AgentChannels'
import { Group, ThreadRow } from './AgentWork'
import { ChannelPlatformIcon } from './icons'
import './agent-work.css'

// What the agent is doing on chat platforms, on its own page: how each connection stands, what was
// asked on it, and the threads it holds open there. Connections are added and changed in its
// configuration, which `onManage` goes to.
export function AgentChannelStatus({ profile, work, onManage }: { profile: AgentProfile; work: Work | null; onManage: () => void }) {
  const headingId = useId()
  const now = useNow(60_000)
  const all = useChannels()
  const channels = all.filter((channel) => channel.profileId === profile.id)
  const threads = work?.threads ?? []
  const [asked, setAsked] = useState<string | null>(null)
  return <section className="agent-work" aria-labelledby={headingId}>
    <div className="profile-editor-section-heading agent-channel-status-heading">
      <div><h3 id={headingId}>{t('ProfileEditor.channels')}</h3><p>{t('AgentChannelStatus.hint')}</p></div>
      <button type="button" className="button ghost" onClick={onManage}>{t('AgentChannelStatus.manage')}</button>
    </div>
    {channels.length === 0 && threads.length === 0 && <p className="agent-work-empty">{t('AgentChannelStatus.none')}</p>}
    {channels.length > 0 && <Group title={t('AgentChannelStatus.connections')} count={channels.length}>
      {channels.map((channel) => {
        const label = channelPlatform(channel.platform).label
        return <li key={channel.id}>
          <button type="button" className="agent-work-row" aria-expanded={asked === channel.id} onClick={() => setAsked(asked === channel.id ? null : channel.id)}>
            <span className="agent-work-platform" role="img" aria-label={label} title={label}><ChannelPlatformIcon platform={channel.platform} /></span>
            <span className="agent-work-title">{label}</span>
            <span className="agent-work-state agent-channel-status-state" title={channelStateText(channel)} data-waiting={(channel.enabled && channel.state === 'failed') || undefined}>{channelStateText(channel)}</span>
            <span className="agent-work-time">{t('AgentChannels.requests')}</span>
          </button>
          {asked === channel.id && <ChannelRequests channel={channel} />}
        </li>
      })}
    </Group>}
    {threads.length > 0 && <Group title={t('AgentChannelStatus.threads')} count={threads.length}>{threads.map((thread) => <ThreadRow key={thread.conversationId} thread={thread} now={now} />)}</Group>}
  </section>
}
