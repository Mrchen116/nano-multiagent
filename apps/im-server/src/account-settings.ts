import {settingsHttp} from '@nano/product-contracts/im-settings-http';
import {captureContactChanges} from './contact-changes.js';
import {captureDynamicGroupTitles} from './conversation-name.js';
import {broadcastUserProfileUpdated} from './human-avatar-projection.js';
import {fail,one,type ImContext,type Row} from './context.js';
import {IdentityError, requireCompanyAdmin, type User} from './identity.js';

/** Format an authenticated human user's `/im/v1/me` account payload. */
export function formatAccountProfile(user: User) {
  return Object.fromEntries(
    [
      "id",
      "username",
      "display_name",
      ...(user.signature ? ["signature"] : []),
      "owner_id",
      "owned_node_ids",
      "default_entry_node_id",
      "locale",
      "created_at",
      "avatar_version",
      "email",
      "email_verified",
      "has_password",
    ]
      .map((key) => [key, key === "avatar_version" || key === "email" ? (user[key] ?? null) : user[key]])
      .concat([["user_id", user.id]]),
  );
}

/** Apply an account patch and publish the same identity updates from both entry points. */
export function updateAccount(ctx: ImContext, user: User, raw: Row) {
  const {identity}=ctx;
  const input = settingsHttp.updateAccount.bodySchema.safeParse(raw);
  if (!input.success)
    throw new IdentityError(422, String(input.error.issues[0]?.path[0] ?? 'profile') + ' has invalid length or type');
  const payload = input.data, displayName = payload.display_name;
  if (!displayName.trim()) throw new IdentityError(400, "display_name must be non-empty");
  const defaultNode =
    payload.default_entry_node_id == null
      ? null
      : payload.default_entry_node_id.trim() || null;
  if (defaultNode && !user.owned_node_ids.includes(defaultNode))
    throw new IdentityError(400, "default_entry_node_id not owned by user");
  if (payload.locale && [...payload.locale].length > 8) throw new IdentityError(422, "locale has invalid length or type");
  const locale =
    payload.locale == null ? user.locale : payload.locale.trim() || user.locale;
  const signature = payload.signature === undefined ? user.signature : payload.signature || null;
  const publishContacts = signature !== user.signature
    ? captureContactChanges(ctx, {memberId:user.id}) : undefined;
  const publishDynamicTitles = displayName !== user.display_name
    ? captureDynamicGroupTitles(ctx, { userId: user.id }) : undefined;
  identity.run(
    `UPDATE users SET display_name=?,default_entry_node_id=CASE WHEN ? THEN default_entry_node_id ELSE ? END,
      locale=?,signature=? WHERE id=?`,
    displayName, Number(payload.default_entry_node_id === undefined), defaultNode, locale, signature, user.id,
  );
  publishContacts?.();
  const updated = identity.user(user.id)!;
  if (displayName !== user.display_name) {
    broadcastUserProfileUpdated(ctx, updated);
    publishDynamicTitles?.();
  }
  return formatAccountProfile(updated);
}

/** Read the current policy fields available to active members. */
export function readPolicies(ctx: ImContext, user: User) {
  ctx.identity.requireSpace(user,'company:default');
  return settingsHttp.policies.response.parse(one(ctx.db, 'SELECT * FROM settings_policies LIMIT 1'));
}

/** Persist the existing compatibility settings without changing runtime enforcement. */
export function updatePolicies(ctx: ImContext, user: User, raw: unknown) {
  requireCompanyAdmin(user);
  ctx.identity.requireSpace(user,'company:default');
  const parsed = settingsHttp.updatePolicies.bodySchema.safeParse(raw);
  if (!parsed.success || !parsed.data.default_model.trim()) fail(422, "Invalid settings policy");
  const b = parsed.data, fields = Object.keys(b) as (keyof typeof b)[];
  ctx.db.prepare(`UPDATE settings_policies SET ${fields.map(k => `${k}=?`).join(',')}`).run(...fields.map(k => b[k]));
  return readPolicies(ctx, user);
}
