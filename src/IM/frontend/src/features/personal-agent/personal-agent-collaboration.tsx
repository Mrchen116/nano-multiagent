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

/** Only the latest human request can own the line. Never fall back to older pending messages. */
export function directAgentStatus(messages: Message[], selfId: string, offline: boolean, unavailable = false) {
  if (unavailable) return undefined;
  const quoted = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.thread_root_message_id) continue;
    if (message.sender_type === 'agent' && message.reply_to) {
      quoted.add(message.reply_to.message_id);
    }
    if (message.sender_type === 'user') {
      if (message.sender_user_id !== selfId || message.delivery_status === 'failed' || quoted.has(message.id)) return;
      if (offline && message.agent_handling === 'waiting') return 'offline';
      if (offline && message.agent_handling === 'thinking') return 'accepted';
      return message.agent_handling;
    }
  }
}

export function PersonalAgentCollaboration({state, agentId, status}: {
  state?: PersonalAgentState;
  agentId: string;
  status?: keyof typeof labels;
}) {
  useTranslation();
  const zh=getCurrentLanguage()==='zh', text=(cn:string,en:string)=>zh?cn:en;
  if (!status && !state?.binding) return null;
  return <div className="pa-collaboration">
    {status && <p className="pa-notice pa-waiting" role="status"><Avatar id={agentAvatarId(agentId)} size={24} /><span>{labels[status][zh ? 0 : 1]}</span></p>}
    {state?.binding && state.binding.status !== 'active' && status !== 'offline' &&<p className="pa-notice" role="status">{text('助手尚未就绪，工作请求会保留；节点恢复后继续。','Your assistant is not ready. Requests remain saved for recovery.')}</p>}
    {state?.binding && <PersonalAgentIncidents bindingId={state.binding.binding_id}/>}
  </div>;
}
