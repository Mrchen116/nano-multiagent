import { personalHttp, type CreatePersonalAgent } from '@nano/product-contracts/im-personal-http';
import type { PersonalAgentPolicy } from '@nano/product-contracts/im-personal-http';
import { sendImJson } from '../auth/auth-fetch';

export type { PersonalAgentBinding, PersonalAgentPolicy, PersonalAgentState } from '@nano/product-contracts/im-personal-http';
export type { BlockedPersonalContact, CreatePersonalAgent, PersonalIncident } from '@nano/product-contracts/im-personal-http';

export const getPersonalAgent = () => sendImJson(personalHttp.state.request({}));
export const getPersonalAgentSettings = (signal?: AbortSignal) => sendImJson(personalHttp.state.request({}), signal);
export const createPersonalAgent = (input: CreatePersonalAgent) => sendImJson(personalHttp.create.request({body: input}));
export const updatePersonalAgentPolicy = (input: Partial<Omit<PersonalAgentPolicy, 'revision'>> & {expected_revision: number}) =>
  sendImJson(personalHttp.policy.request({body: input}));
export const renamePersonalAgent = (display_name: string) => sendImJson(personalHttp.rename.request({body: {display_name}}));
export const getPersonalIncidents = () => sendImJson(personalHttp.incidents.request({}));
export const respondToPersonalIncident = (id: string, action: 'block' | 'misunderstanding' | 'dismiss') =>
  sendImJson(personalHttp.decide.request({params:{id}, body:{action}}));
export const getBlockedPersonalContacts = () => sendImJson(personalHttp.blocks.request({}));
export const getBlockedPersonalContactSettings = (signal?: AbortSignal) => sendImJson(personalHttp.blocks.request({}), signal);
export const unblockPersonalContact = (actorId: string) => sendImJson(personalHttp.unblock.request({params:{actorId}}));
