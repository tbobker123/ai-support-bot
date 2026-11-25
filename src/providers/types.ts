/** One message in the visitor's conversation, as sent by the widget. */
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** A provider-neutral tool definition (JSON Schema parameters). */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, { type: string; description: string }>;
    required: string[];
    additionalProperties: false;
  };
}

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
}

export interface ProviderResult {
  /** Visible reply text (may be empty when the model only called a tool). */
  text: string;
  toolCalls: ToolCall[];
  /** "refusal" = the model declined for safety reasons; "max_tokens" = reply was cut off. */
  stop: "end" | "tool" | "refusal" | "max_tokens";
}

export interface GenerateRequest {
  /** Identical on every request (instructions + knowledge), so Claude can cache it. */
  system: string;
  /** Changes between requests (e.g. the current time). Sent after `system`, outside the cache. */
  context?: string;
  history: ChatTurn[];
  tools: ToolSpec[];
}

/** Anything that can answer a chat turn. Implemented by Claude and Workers AI. */
export interface ChatProvider {
  readonly name: string;
  generate(req: GenerateRequest): Promise<ProviderResult>;
}
