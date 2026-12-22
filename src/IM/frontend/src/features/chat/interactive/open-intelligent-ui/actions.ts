import { defineAction, type ActionEvent } from "@openuidev/react-lang";
import { z } from "zod/v4";
import { copyText } from "../../../../clipboard";

export const CopyToClipboard = defineAction({
  name: "CopyToClipboard",
  description: "Copy text to the clipboard, e.g. a shopping list built with @Join",
  params: z.object({ text: z.string() }),
});

export const actions = [CopyToClipboard];

/**
 * Runs this library's custom actions. Returns a promise of whether it worked,
 * or null when the event is not one of them (a built-in step the host handles).
 */
export function runLibraryAction(event: ActionEvent): Promise<boolean> | null {
  if (event.type === CopyToClipboard.name) {
    const text = (event.params as { text?: unknown }).text;
    return typeof text === "string" ? copyText(text) : Promise.resolve(false);
  }
  return null;
}
