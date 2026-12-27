import { Link } from 'react-router-dom';
import { retryReason, useWaitDuration, waitWorkLink } from '../agent-wait';
import { Avatar, agentAvatarId } from "../chat/components/avatar";
import { PersonalAgentIncidents } from './personal-agent-incidents';
import { getCurrentLanguage, useTranslation } from '../../i18n';
import type { PersonalAgentState } from './personal-agent-api';
import type { Message } from '../chat/chat-types';
import './personal-agent.css';

const labels = {
  waiting: ['消息已发出，等待对方接收…', 'Message sent. Waiting for the recipient…'],
  accepted: ['消息已接收，等待处理…', 'Message received. Waiting for processing…'],
  thinking: ['正在思考…', 'Thinking…'],
  offline: ['对方暂时离线，上线后将收到消息', 'Currently offline. Your message will arrive when they reconnect.'],
};

/** Only the latest human request can own the line. Any subsequent agent reply or failure notice clears it regardless of reply_to. */
export function directAgentStatus(messages: Message[], selfId: string, offline: boolean, unavailable = false) {
  if (unavailable) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.thread_root_message_id) continue;
    if (message.sender_type === 'agent') return undefined;
    if (message.sender_type === 'system' && message.system_notice?.kind === 'agent_processing_failed') return undefined;
    if (message.sender_type === 'user') {
      if (message.sender_user_id !== selfId || message.delivery_status === 'failed') return;
      if (offline && message.agent_handling === 'waiting') return 'offline';
      if (offline && message.agent_handling === 'thinking') return 'accepted';
      if (message.agent_handling === 'thinking' && message.agent_wait) return message.agent_wait;
      return message.agent_handling;
    }
  }
}

export function PersonalAgentCollaboration({state, agentId, status}: {
  state?: PersonalAgentState;
  agentId: string;
  status?: keyof typeof labels | Message['agent_wait'];
}) {
  useTranslation();
  const zh=getCurrentLanguage()==='zh', text=(cn:string,en:string)=>zh?cn:en;
  const wait = typeof status === 'object' ? status : undefined;
  const retrying = wait?.kind === 'retrying';
  const reason = retryReason(wait?.reason);
  const duration = useWaitDuration(wait?.kind === 'quiet' ? wait.since_ms : undefined, wait?.server_ms);
  const notice = typeof status === 'string' ? labels[status][zh ? 0 : 1]
    : retrying ? (reason ? reason + text('，', '. ') : '') + text('正在自动重试…', 'Retrying automatically…')
    : text(`仍在处理，已等待 ${duration}`, `Still working. Waiting for ${duration}`);
  if (!status && !state?.binding) return null;
  return <div className="pa-collaboration">
    {status && <p className="pa-notice pa-waiting" role="status"><Avatar id={agentAvatarId(agentId)} size={24} /><span className={retrying ? 'pa-retrying' : undefined}>{notice}
      {wait?.session_id && wait.turn_id && <Link to={waitWorkLink(agentId, wait)}>{text('查看详情', 'View details')}</Link>}
    </span></p>}
    {state?.binding && state.binding.status !== 'active' && status !== 'offline' &&<p className="pa-notice" role="status">{text('助手尚未就绪，工作请求会保留；节点恢复后继续。','Your assistant is not ready. Requests remain saved for recovery.')}</p>}
    {state?.binding && <PersonalAgentIncidents bindingId={state.binding.binding_id}/>}
  </div>;
}
