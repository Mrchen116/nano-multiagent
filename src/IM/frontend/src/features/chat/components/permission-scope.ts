import type { PermissionPresentation } from "@nano/product-contracts/permission-presentation";
import type { TFunction } from "i18next";
import type { PermissionRequest } from "../chat-types";

type Input = Record<string, unknown>;

function record(value: unknown): Input | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Input : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function paths(values: unknown[]): string[] {
  const result = new Set<string>();
  for (const value of values.flat()) {
    const item = record(value);
    const path = text(value) ?? text(item?.path ?? item?.Path ?? item?.file_path);
    if (path) result.add(path);
  }
  return [...result];
}

function categoryForScope(category: PermissionPresentation["category"], tool?: string) {
  // These protocol methods carry a specific action even without ACP metadata.
  if (category !== "generic_tool") return category;
  if (tool === "item/fileChange/requestApproval" || tool === "applyPatchApproval") return "change_file";
  if (tool === "item/commandExecution/requestApproval" || tool === "execCommandApproval") return "execute_command";
  return category;
}

/** Present only the operation and targets evidenced by this approval summary. */
export function permissionScope(request: PermissionRequest, presentation: PermissionPresentation, t: TFunction) {
  const input = request.tool_input ?? {};
  const nested = record(input.input);
  const sources = nested ? [nested, input] : [input];
  const values = (...keys: string[]) => sources.flatMap(source => keys.map(key => source[key]));
  const pick = (...keys: string[]) => values(...keys).map(text).find(Boolean);
  const category = categoryForScope(presentation.category, request.tool_name);
  const embedded = paths(values("locations"));
  const locations = paths([request.locations, embedded]);
  const external = locations.filter(path => !embedded.includes(path));
  const notes = [...new Set(values("toolSummary", "description", "reason").map(text).filter((v): v is string => !!v))];
  const { contextReason, target } = presentation;
  // The owner relay also puts the synthesized title/target into question for legacy clients.
  const isPreview = contextReason === presentation.title || contextReason === `${presentation.title}：${target}`;
  const reason = contextReason && !isPreview && !notes.includes(contextReason) ? contextReason : null;
  const common = { external, reason, notes };
  if (category === "execute_command") {
    const commands = values("CommandLine", "command", "command_line", "commandLine", "cmd", "script", "program");
    const command = commands.map(text).find(Boolean);
    const argv = [...commands, ...values("argv")].find((v): v is string[] =>
      Array.isArray(v) && v.length > 0 && v.every(arg => typeof arg === "string"));
    const cwd = pick("cwd", "Cwd", "WorkingDirectory");
    const action = t("chat.permission.runCommand");
    return {
      ...common, category, command, argv, cwd,
      notes: notes.filter(note => note !== command && note !== cwd),
      reason: reason === command || reason === cwd ? null : reason,
      action, title: t("chat.permission.requestAction", { action: action.toLowerCase() }),
      short: command ?? argv?.[0] ?? t("chat.permission.missingCommand"),
    } as const;
  }
  if (category === "edit_file" || category === "change_file" || category === "write_file" ||
      category === "read_file" || category === "move_file" || category === "delete_file") {
    const parameters = paths(values("files", "Path", "path", "file_path", "filePath", "target_file", "target", "paths", "Paths", "directory", "move_path"));
    const files = paths([locations, parameters]);
    // The shared preview may fall back to cwd. A working directory is not a file target.
    const cwd = pick("cwd", "Cwd", "WorkingDirectory");
    if (!files.length && target && target !== cwd) files.push(target);
    const conflict = locations.length > 0 && parameters.length > 0 &&
      (locations.length !== parameters.length || parameters.some(path => !locations.includes(path)));
    const action = t(`chat.permission.${category}`);
    const short = conflict ? t("chat.permission.conflictingPaths")
      : files.length > 1 ? t("chat.permission.fileCount", { count: files.length })
      : files[0]?.split(/[\\/]/).filter(Boolean).pop() ?? files[0] ?? t("chat.permission.file");
    const title = `${t("chat.permission.requestAction", { action: action.toLowerCase() })} ${short}`;
    const hint = !files.length ? t("chat.permission.missingFile")
      : category === "write_file" && !pick("content", "Content", "text") ? t("chat.permission.noWriteContent")
      : (category === "edit_file" || category === "change_file") && !pick("patch", "diff", "new_string", "content")
        ? t("chat.permission.noChanges") : null;
    return { ...common, category, files, parameters, locations, conflict, hint, action, short, title, cwd } as const;
  }
  const generic = category === "generic_tool" || category === "mcp_tool";
  const resource = generic ? pick("resource") : undefined;
  const object = resource ?? target;
  return {
    ...common, category, generic, resource, notes: notes.filter(note => note !== object),
    title: presentation.title, action: presentation.title, short: object,
  } as const;
}
