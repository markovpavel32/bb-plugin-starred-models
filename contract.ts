// Shared wire contract. Both entries import it, so it must stay free of
// server-only imports: app.tsx bundles it for the browser.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { quotaRpc } from "./quotas";
import type { QuotaMap } from "./quotas";

export type { QuotaMap };

/**
 * Model key used by the native-menu bridge (`${providerId}::${model}`),
 * matching the existing `modelKey()` in `native-menu.ts`.
 */
export function starredEntryKey(providerId: string, model: string): string {
  return `${providerId}::${model}`;
}

/**
 * One starred model. A model id is only unique within its provider, so the
 * pair is the key everywhere — storage, toggling, and rendering.
 *
 * `displayName` is stored next to the id so a star still reads correctly when
 * the provider's catalog is cold, offline, or no longer offers the model.
 * Optional fields hold the user's menu metadata and saved reasoning level.
 */
export const starredEntrySchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  displayName: z.string().min(1),
  alias: z.string().optional(),
  groupId: z.string().optional(),
  reasoningLevel: z.string().optional(),
});
export type StarredEntry = z.infer<typeof starredEntrySchema>;

export const starredGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  collapsed: z.boolean(),
});
export type StarredGroup = z.infer<typeof starredGroupSchema>;

export const starredStateSchema = z.object({
  /** Star order: the newest star is last. */
  starred: z.array(starredEntrySchema),
  groups: z.array(starredGroupSchema),
});
export type StarredState = z.infer<typeof starredStateSchema>;

export const starredEditSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("alias"), key: z.string(), alias: z.string() }),
  z.object({
    type: z.literal("move"),
    key: z.string(),
    groupId: z.string().nullable(),
    before: z.string().nullable(),
  }),
  z.object({ type: z.literal("groupCreate"), name: z.string() }),
  z.object({ type: z.literal("groupRename"), id: z.string(), name: z.string() }),
  z.object({ type: z.literal("groupDelete"), id: z.string() }),
  z.object({ type: z.literal("groupToggle"), id: z.string() }),
  z.object({ type: z.literal("groupMove"), id: z.string(), before: z.string().nullable() }),
  z.object({ type: z.literal("reasoning"), key: z.string(), reasoningLevel: z.string() }),
]);
export type StarredEdit = z.infer<typeof starredEditSchema>;

export const rpcContract = defineRpcContract({
  state: {
    input: z.object({}),
    output: starredStateSchema,
  },
  toggle: {
    input: starredEntrySchema,
    output: starredStateSchema,
  },
  edit: {
    input: starredEditSchema,
    output: starredStateSchema,
  },
  ...quotaRpc,
});
