import { z } from 'zod';

const id = z.string().trim().min(1);
const participant = z.strictObject({type:z.enum(['agent','user']), id});
const visibility = z.enum(['private','public']);
const chat = {conversation_id:id};
const thread = {...chat, root_id:id};
const page = {query:z.string().optional(), cursor:id.optional()};
const actorHelp = '{type:"user",id:user_id} or {type:"agent",id:agent_id}';

const queries = {
  'chat.people': [page, 'Find people and their visible assistants. Optional query, cursor.'],
  'chat.person': [{user_id:id}, 'Inspect a person and their visible assistants by user_id.'],
  'chat.contacts': [{...page, kind:z.enum(['human','agent']).optional()}, 'Find contacts. Optional query, kind (human or agent), cursor. Disambiguate matching names before selecting IDs.'],
  'chat.contact': [{user_id:id}, 'Inspect one contact by user_id.'],
  'chat.public_groups': [{query:z.string().optional()}, 'Discover public groups by optional query without reading history.'],
  'chat.unread_threads': [chat, 'List the owner’s unread threads by conversation_id without marking them read.'],
  'chat.thread': [thread, 'Check thread title and owner follow state by conversation_id, root_id.'],
} as const;

const actions = {
  ...queries,
  'chat.create_group': [{title:id, participants:participant.array(), visibility:visibility.optional()}, 'Create a group as owner. title, participants (array of '+actorHelp+'), optional visibility (private by default or public).'],
  'chat.create_direct': [{participant}, 'Open an owner direct chat. participant is '+actorHelp+'.'],
  'chat.set_preferences': [{...chat,pinned:z.boolean().optional(),muted:z.boolean().optional()}, 'Set owner preferences by conversation_id and at least one boolean pinned or muted.'],
  'chat.rename': [{...chat,title:id}, 'Rename the chat for everyone by conversation_id, title.'],
  'chat.set_visibility': [{...chat,visibility}, 'Change group visibility by conversation_id, visibility (private or public).'],
  'chat.hide': [chat, 'Hide a chat for the owner by conversation_id.'],
  'chat.join_as_owner': [chat, 'Join a public group as the owner by conversation_id. For the PA itself use conversations.join instead.'],
  'chat.leave': [chat, 'Leave a group as the owner by conversation_id.'],
  'chat.delete': [chat, 'Dissolve a group or permanently delete eligible direct history by conversation_id.'],
  'chat.add_participants': [{...chat,participants:participant.array().min(1)}, 'Invite members by conversation_id, participants (array of '+actorHelp+').'],
  'chat.remove_participant': [{...chat,participant}, 'Remove a group member by conversation_id, participant ('+actorHelp+').'],
  'chat.follow_thread': [{...thread,following:z.boolean()}, 'Set owner follow state by conversation_id, root_id, following (boolean).'],
  'chat.rename_thread': [{...thread,title:id}, 'Rename a shared thread by conversation_id, root_id, title.'],
  'chat.fork': [{...chat,fork_message_id:id}, 'Branch an agent direct chat by conversation_id, fork_message_id of a completed reply.'],
  'chat.distill': [{sources:z.strictObject({...chat,source_agent_id:id}).array().min(1),execution_agent_id:id,target_scope:z.enum(['agent','global'])},
    'Prepare a skill distillation draft. sources (array of {conversation_id,source_agent_id}), execution_agent_id, target_scope (agent or global).'],
} as const;

export const chatQueries: readonly string[] = Object.keys(queries);
export const chatOperationGuide: Record<string,string> = Object.fromEntries(
  Object.entries(actions).map(([name,[,description]]) => [name,description]),
);

type ChatOperation = {
  [K in keyof typeof actions]: {action: K} & z.infer<z.ZodObject<typeof actions[K][0]>>
}[keyof typeof actions];

/** Accept only the selected operation's fields, including nested member references. */
export function parseChatOperation(action:string, args:unknown):ChatOperation | undefined {
  if (!Object.hasOwn(actions,action)) return;
  const [fields] = actions[action as keyof typeof actions];
  const parsed = z.strictObject(fields).safeParse(args);
  if (!parsed.success) return;
  if (action === 'chat.set_preferences' && !Object.keys(parsed.data).length) return;
  return {action, ...parsed.data} as ChatOperation;
}
