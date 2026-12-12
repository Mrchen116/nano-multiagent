import type { Identity } from '../../src/identity.js';

/** Create an active test member through first setup or a real team invitation. */
export async function registerActiveUser(identity: Identity, username: string, password: string, displayName: string, locale = 'en') {
  if (identity.isSetupRequired()) return identity.setupInitialAdmin({username,password,displayName,locale});
  const owner = identity.get('SELECT admin_id FROM company_initialization WHERE singleton=1')!.admin_id;
  const invite = identity.createInvite(owner,{},'http://localhost');
  return identity.registerAccount({username,password,displayName,locale,inviteCode:invite.code});
}
