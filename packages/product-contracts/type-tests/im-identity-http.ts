import { identityRequests } from '../src/im-identity-http.js';

function identityCalls() {
  const session = identityRequests.login({username:'alice', password:'pass'}).decode({});
  session.user.owned_node_ids satisfies string[];
  // @ts-expect-error browser JSON cannot supply a usable refresh token
  session.refresh_token satisfies string;
  // @ts-expect-error required registration input is missing
  identityRequests.register({username:'alice',password:'pass'});
  // @ts-expect-error the membership handler accepts only the two published actions
  identityRequests.changeMember('user', 'delete');
  // @ts-expect-error a mutation cannot omit its target and action
  identityRequests.changeMember();
  // @ts-expect-error the member list response is a page
  identityRequests.members('').decode({}).user;
}
