// Compatibility contract for previously published nano-1 cards.
export { interactiveCatalog } from './generated/legacy-card-schema.js';

export const interactiveTools = [
  {
    "name": "conversation_messages",
    "mode": "read",
    "description": "Read messages from the current conversation as the signed-in viewer. Query only.",
    "parameters": {
      "type": "object",
      "properties": {
        "limit": {
          "type": "integer"
        }
      }
    }
  },
  {
    "name": "continue_conversation",
    "mode": "write",
    "description": "Send a new user request with the current UI state to this reply author. Mutation only; returns an enqueue receipt, not a completed business result.",
    "parameters": {
      "type": "object",
      "properties": {
        "message": {
          "type": "string"
        },
        "context": {}
      },
      "required": [
        "message"
      ]
    }
  }
] as const;
