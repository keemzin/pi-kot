import React from "react";

/**
 * Shape passed to custom tool renderers.
 * Derived from the SDK's ToolCall + ToolResultMessage pairing.
 */
export interface ToolCallPart {
  type: "tool-call";
  toolName: string;
  toolCallId: string;
  args: Record<string, unknown>;
  state: "input-available" | "running" | "success" | "error";
  output?: string;
  errorText?: string;
  details?: unknown;
}

export type ToolPlacement = "break" | "inline" | "pin";

export interface ToolRendererProps {
  part: ToolCallPart;
  messageId: string;
  /** True when rendered directly inside the unified Trail timeline. */
  inTrail?: boolean;
}

export interface ToolRegistrationOptions {
  /**
   * Controls how a custom-rendered tool interacts with Trail grouping:
   * - `"inline"`: sits directly inside the Trail spine without splitting it.
   * - `"pin"`: keeps a compact milestone inside the Trail and pins pending
   *   interactive cards right below the Trail until resolved.
   * - `"break"` (default): splits the Trail into a standalone block.
   */
  placement?: ToolPlacement;
}

export type ToolRenderer = React.FC<ToolRendererProps>;

interface RegistryEntry {
  renderer: ToolRenderer;
  placement: ToolPlacement;
}

class ToolRegistry {
  private renderers = new Map<string, RegistryEntry>();

  register(
    toolName: string,
    renderer: ToolRenderer,
    options?: ToolRegistrationOptions,
  ) {
    this.renderers.set(toolName, {
      renderer,
      placement: options?.placement ?? "break",
    });
  }

  get(toolName: string): ToolRenderer | undefined {
    return this.renderers.get(toolName)?.renderer;
  }

  getPlacement(toolName: string): ToolPlacement {
    return this.renderers.get(toolName)?.placement ?? "break";
  }

  has(toolName: string): boolean {
    return this.renderers.has(toolName);
  }
}

export const toolRegistry = new ToolRegistry();
