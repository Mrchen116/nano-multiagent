import {readImQuery} from '@nano/product-contracts/im-http-routes';
import {resourceHttp} from '@nano/product-contracts/im-service-http';
import type {ImQueryArgs} from '@nano/product-contracts/im-http-routes';
import {identityHttp} from '@nano/product-contracts/im-identity-http';
import {desktopQueryPath} from '@nano/product-contracts/desktop-http';

resourceHttp.street.request({query:{coords:'2,48;3,49'}});
// @ts-expect-error Every street route request supplies its coordinates.
resourceHttp.street.request({});
// @ts-expect-error The client cannot rename the field independently of the provider.
resourceHttp.street.request({query:{coord:'2,48;3,49'}});
// @ts-expect-error The provider cannot read an undeclared field.
readImQuery(resourceHttp.street.route, {}).coord;
// @ts-expect-error The current-user endpoint declares no query.
identityHttp.me.request({query:{debug:'true'}});
// @ts-expect-error The Desktop trajectory handshake always carries the data selectors and its ticket.
desktopQueryPath('trajectorySocket', {agent_id:'a',session_id:'s'});

// @ts-expect-error Resolving inherited approval rules requires a workspace.
({} satisfies ImQueryArgs<'GET','/im/v1/nodes/:node_id/approval'>);
({query:{workspace_root:'/workspace'}} satisfies ImQueryArgs<'GET','/im/v1/nodes/:node_id/approval'>);
