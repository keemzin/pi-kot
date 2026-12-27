import { beforeEach, describe, expect, it, vi } from "vitest";
import * as apiClient from "../lib/api-client";
import { useSessionStore } from "./session-store";

describe("session-store project switching", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useSessionStore.setState({
      projects: [
        { id: "default", name: "Default Workspace", path: "/tmp/default" } as never,
        { id: "pi-kot", name: "pi-kot", path: "/tmp/pi-kot" } as never,
      ],
      activeProjectId: "pi-kot",
      activeSessionId: "sess-pikot-1",
      sessions: [
        {
          sessionId: "sess-pikot-1",
          projectId: "pi-kot",
          isLive: true,
          messageCount: 2,
          lastActivityAt: "2026-12-28T00:00:00.000Z",
          createdAt: "2026-12-28T00:00:00.000Z",
        },
      ],
      projectSessions: {
        "pi-kot": [
          {
            sessionId: "sess-pikot-1",
            projectId: "pi-kot",
            isLive: true,
            messageCount: 2,
            lastActivityAt: "2026-12-28T00:00:00.000Z",
            createdAt: "2026-12-28T00:00:00.000Z",
          },
        ],
        default: [
          {
            sessionId: "sess-default-1",
            projectId: "default",
            isLive: false,
            messageCount: 4,
            lastActivityAt: "2026-12-27T00:00:00.000Z",
            createdAt: "2026-12-27T00:00:00.000Z",
          },
        ],
      },
      sseClient: undefined,
    });
  });

  it("switches activeProjectId and keeps pi-kot list clean when creating a session in another project", async () => {
    vi.spyOn(apiClient, "createSession").mockResolvedValue({
      sessionId: "sess-default-new",
      projectId: "default",
      createdAt: "2026-12-28T01:00:00.000Z",
    });
    vi.spyOn(useSessionStore.getState(), "connectSSE").mockImplementation(() => {});
    vi.spyOn(useSessionStore.getState(), "loadProjectSessions").mockResolvedValue();

    const id = await useSessionStore.getState().createAndActivate("default");
    expect(id).toBe("sess-default-new");

    const state = useSessionStore.getState();
    expect(state.activeProjectId).toBe("default");
    expect(state.activeSessionId).toBe("sess-default-new");
    expect(state.sessions.map((s) => s.sessionId)).toEqual([
      "sess-default-new",
      "sess-default-1",
    ]);
    expect(state.projectSessions["pi-kot"]?.map((s) => s.sessionId)).toEqual([
      "sess-pikot-1",
    ]);
    expect(state.projectSessions.default?.map((s) => s.sessionId)).toEqual([
      "sess-default-new",
      "sess-default-1",
    ]);
  });

  it("syncs activeProjectId when activating a session belonging to another project", async () => {
    vi.spyOn(apiClient, "getSessionMessages").mockResolvedValue({ messages: [] });
    vi.spyOn(useSessionStore.getState(), "connectSSE").mockImplementation(() => {});

    await useSessionStore.getState().setActiveSession("sess-default-1");

    const state = useSessionStore.getState();
    expect(state.activeSessionId).toBe("sess-default-1");
    expect(state.activeProjectId).toBe("default");
    expect(state.sessions.map((s) => s.sessionId)).toEqual(["sess-default-1"]);
  });
});
