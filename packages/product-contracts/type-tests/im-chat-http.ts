import { chatRelayHttp,chatRequest } from '../src/im-chat-http.js';

function chatCalls() {
  // @ts-expect-error the receipt endpoint transports message_ids as an array
  chatRelayHttp.receipts.request({body:{message_ids:'message'}});
  // @ts-expect-error the thread URL needs its root as well as its conversation
  chatRelayHttp.thread.request({params:{conversation_id:'room'}});
  const params = {conversation_id:'c'};
  chatRequest('forkConversation',{params,body:{fork_message_id:'m'}}).decode({}).participants.map(actor => actor.id);
  // @ts-expect-error a read boundary requires the displayed message ID
  chatRequest('markConversationRead',{params,body:{}});
  // @ts-expect-error path parameters must name the operation's actual segment
  chatRequest('lookupMessageAttempt',{params:{conversation_id:'c',message_id:'m'}});
  // @ts-expect-error a 204 delete takes no JSON payload
  chatRequest('deleteConversation',{params,body:{}});
  // @ts-expect-error join is explicitly encoded as empty JSON
  chatRequest('joinConversation',{params});
  // @ts-expect-error search accepts the published kinds
  chatRequest('searchMessages',{query:{q:'hello',kind:'private'}});
  // @ts-expect-error a search result has no numeric cursor
  const cursor:number = chatRequest('searchMessages',{query:{q:'hi',kind:'all'}}).decode({}).next_cursor;
}
