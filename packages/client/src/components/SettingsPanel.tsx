/**
 * Settings Panel — grouped vertical navigation rail on desktop,
 * drill-down grouped list on mobile, with quick search across sections.
 */
import { useState, useEffect, useMemo } from "react";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  Globe,
  KeyRound,
  MessageCircle,
  Package,
  Palette,
  Plug,
  Search,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import { SlidePanel } from "./SlidePanel";
import { AppearanceTab } from "./settings/AppearanceTab";
import { ChatTab } from "./settings/ChatTab";
import { ProvidersTab } from "./settings/ProvidersTab";
import { AgentTab } from "./settings/AgentTab";
import { GeneralTab } from "./settings/GeneralTab";
import { PackagesTab } from "./PackagesTab";
import { SkillsTab } from "./SkillsTab";
import { McpTab } from "./MCPPanel";
import { TunnelTab } from "./TunnelTab";
import { useSessionStore } from "../stores/session-store";
import { useI18n } from "../hooks/useI18n";

export type SettingsTab =
  | "appearance"
  | "chat"
  | "providers"
  | "agent"
  | "packages"
  | "skills"
  | "mcp"
  | "tunnel"
  | "general";

interface Props {
  onClose: () => void;
  initialTab?: SettingsTab;
}

interface NavItem {
  id: SettingsTab;
  label: string;
  description: string;
  keywords: string;
  icon: React.ReactNode;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

export function SettingsPanel({ onClose, initialTab }: Props) {
  const { t } = useI18n();
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "appearance");
  const [mobileDetailOpen, setMobileDetailOpen] = useState(initialTab !== undefined);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const [isMobile, setIsMobile] = useState(
    typeof window !== "undefined" ? window.innerWidth <= 600 : false,
  );

  const activeProjectId = useSessionStore((s) => s.activeProjectId);
  const projects = useSessionStore((s) => s.projects);
  const projectPath = useMemo(() => {
    if (activeProjectId === undefined) return undefined;
    return projects.find((p) => p.id === activeProjectId)?.path;
  }, [activeProjectId, projects]);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 600);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (initialTab !== undefined) {
      setTab(initialTab);
      setMobileDetailOpen(true);
    }
  }, [initialTab]);

  const groups = useMemo<NavGroup[]>(() => {
    const extensionItems: NavItem[] = [
      {
        id: "packages",
        label: t("settings.tabs.packages") || "Packages",
        description: "Install, update, and toggle extensions",
        keywords: "extensions plugins install npm recommend",
        icon: <Package size={15} />,
      },
      {
        id: "skills",
        label: t("settings.tabs.skills") || "Skills",
        description: "Manage agent skills and overrides",
        keywords: "skills prompt rules enable disable",
        icon: <Sparkles size={15} />,
      },
      {
        id: "mcp",
        label: "MCP Servers",
        description: "Configure Model Context Protocol tools",
        keywords: "mcp servers tools stdio http sse",
        icon: <Plug size={15} />,
      },
    ];

    return [
      {
        label: "Personalize",
        items: [
          {
            id: "appearance",
            label: t("settings.tabs.appearance") || "Appearance",
            description: "Theme, accent color, message bubble, code style",
            keywords: "theme dark light accent bubble color inline code",
            icon: <Palette size={15} />,
          },
          {
            id: "chat",
            label: t("settings.appearance.chat") || "Chat",
            description: "Trail grouping, thinking, scroll, touch, media",
            keywords:
              "sticky header fly to top token usage turn files thinking trail group compress images swipe sidebar",
            icon: <MessageCircle size={15} />,
          },
        ],
      },
      {
        label: "Models & Agent",
        items: [
          {
            id: "providers",
            label: t("settings.tabs.providers") || "Providers",
            description: "API keys, custom providers, and models",
            keywords: "api key openai anthropic ollama custom provider model editor",
            icon: <KeyRound size={15} />,
          },
          {
            id: "agent",
            label: t("settings.tabs.agent") || "Agent",
            description: "Default model, thinking level, safety, orchestrator",
            keywords: "default model thinking level scope hide unused orchestrator permission guard destructive confirm safety bash rm",
            icon: <Bot size={15} />,
          },
        ],
      },
      {
        label: "Extensions",
        items: extensionItems,
      },
      {
        label: "System",
        items: [
          {
            id: "tunnel",
            label: "Remote Access",
            description: "Expose pi-kot via local tunnel",
            keywords: "tunnel ngrok remote access url expose",
            icon: <Globe size={15} />,
          },
          {
            id: "general",
            label: t("settings.tabs.general") || "General",
            description: "Language, versions, about, reload",
            keywords: "language i18n version sdk about reload",
            icon: <Settings2 size={15} />,
          },
        ],
      },
    ];
  }, [t]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (item) =>
            item.label.toLowerCase().includes(q) ||
            item.description.toLowerCase().includes(q) ||
            item.keywords.toLowerCase().includes(q) ||
            g.label.toLowerCase().includes(q),
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [groups, query]);

  const activeItem = useMemo(() => {
    for (const g of groups) {
      for (const item of g.items) {
        if (item.id === tab) return item;
      }
    }
    return undefined;
  }, [groups, tab]);

  const selectItem = (id: SettingsTab) => {
    setError(undefined);
    setTab(id);
    if (isMobile) setMobileDetailOpen(true);
  };

  const renderContent = () => (
    <>
      {error !== undefined && <div className="settings-error">{error}</div>}
      {tab === "appearance" && <AppearanceTab />}
      {tab === "chat" && <ChatTab />}
      {tab === "providers" && <ProvidersTab onError={setError} />}
      {tab === "agent" && <AgentTab onError={setError} />}
      {tab === "packages" && (
        <PackagesTab onError={setError} projectPath={projectPath} />
      )}
      {tab === "skills" && <SkillsTab onError={setError} />}
      {tab === "mcp" && <McpTab />}
      {tab === "tunnel" && <TunnelTab />}
      {tab === "general" && <GeneralTab />}
    </>
  );

  const navContent = (
    <div className="settings-nav">
      <div className="settings-search-wrap">
        <Search size={13} className="settings-search-icon" aria-hidden="true" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search settings…"
          className="settings-search-input"
          aria-label="Search settings"
        />
        {query && (
          <button
            type="button"
            className="settings-search-clear"
            onClick={() => setQuery("")}
            aria-label="Clear search"
          >
            <X size={12} />
          </button>
        )}
      </div>

      <div className="settings-nav-groups">
        {filteredGroups.length === 0 ? (
          <div className="settings-nav-empty">No matching settings</div>
        ) : (
          filteredGroups.map((group) => (
            <div key={group.label} className="settings-nav-group">
              <div className="settings-nav-group-label">{group.label}</div>
              {group.items.map((item) => {
                const isActive = !isMobile && item.id === tab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`settings-nav-item${isActive ? " is-active" : ""}`}
                    onClick={() => selectItem(item.id)}
                  >
                    <span className="settings-nav-item-icon" aria-hidden="true">
                      {item.icon}
                    </span>
                    <span className="settings-nav-item-meta">
                      <span className="settings-nav-item-label">{item.label}</span>
                      {isMobile && (
                        <span className="settings-nav-item-desc">
                          {item.description}
                        </span>
                      )}
                    </span>
                    {isMobile && (
                      <ChevronRight
                        size={14}
                        className="settings-nav-item-chevron"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );

  return (
    <SlidePanel
      open
      onClose={onClose}
      side="center"
      closeOnBackdropClick={!isMobile}
      className={isMobile ? undefined : "settings-panel-split"}
      header={
        isMobile ? (
          <header className="settings-header">
            <div className="settings-header-title-row">
              {mobileDetailOpen && (
                <button
                  type="button"
                  className="settings-back-btn"
                  onClick={() => setMobileDetailOpen(false)}
                  aria-label="Back to settings menu"
                >
                  <ChevronLeft size={16} />
                  <span>Settings</span>
                </button>
              )}
              <span className="settings-header-title">
                {mobileDetailOpen
                  ? activeItem?.label ?? "Settings"
                  : "Settings"}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="settings-close"
              title="Close (Esc)"
              aria-label="Close settings"
              style={{ flexShrink: 0 }}
            >
              <X size={16} />
            </button>
          </header>
        ) : null
      }
      style={
        isMobile
          ? {
              width: "100vw",
              maxWidth: "100vw",
              height: "100dvh",
              maxHeight: "100dvh",
              borderRadius: 0,
            }
          : {
              width: "min(980px, 92vw)",
              maxWidth: "92vw",
              height: "min(760px, 84vh)",
              maxHeight: "84vh",
            }
      }
    >
      {isMobile ? (
        <div className="settings-mobile-shell">
          {mobileDetailOpen ? (
            <div className="settings-pane-content">{renderContent()}</div>
          ) : (
            navContent
          )}
        </div>
      ) : (
        <div className="settings-split-shell">
          {navContent}
          <div className="settings-pane">
            <div className="settings-pane-header">
              <div className="settings-pane-header-meta">
                {activeItem && (
                  <>
                    <span className="settings-pane-title">{activeItem.label}</span>
                    <span className="settings-pane-desc">{activeItem.description}</span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                className="settings-close settings-pane-close"
                title="Close (Esc)"
                aria-label="Close settings"
              >
                <X size={16} />
              </button>
            </div>
            <div className="settings-pane-content">{renderContent()}</div>
          </div>
        </div>
      )}
    </SlidePanel>
  );
}
