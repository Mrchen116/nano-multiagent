import { identityRequests, type MemberAction } from '@nano/product-contracts/im-identity-http';
import { sendImJson as send } from './auth-fetch';

export const currentUser = (signal?: AbortSignal) => send(identityRequests.me(), signal);
export const joinTeam = () => send(identityRequests.join());
export const listMembers = (cursor: string, status?: "pending") => send(identityRequests.members(cursor, status));
export const changeMember = (userId: string, action: MemberAction) => send(identityRequests.changeMember(userId, action));
