import { identityRequests, type MemberAction } from '@nano/product-contracts/im-identity-http';
import { sendImJson as send } from './auth-fetch';

export const currentUser = (signal?: AbortSignal) => send(identityRequests.me(), signal);
export const joinTeam = () => send(identityRequests.join());
export const listMembers = (cursor: string) => send(identityRequests.members(cursor));
export const changeMember = (userId: string, action: MemberAction) => send(identityRequests.changeMember(userId, action));
