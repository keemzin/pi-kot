import { useEffect, useState } from "react";
import {
	FolderOpen,
	GitBranch,
	Terminal,
	Activity,
	Layers,
	Sparkles,
	Blocks,
	Settings,
	LogOut,
} from "lucide-react";
import { getStoredToken } from "../lib/api-client";
import { useLayoutStore, type ExplorerTab } from "../stores/layout-store";
import { useSessionStore } from "../stores/session-store";
import type { SessionContextResponse } from "../lib/api-client/types";
import { ContextInspectPopover, ContextRing } from "./ContextBar";
import { useI18n } from "../hooks/useI18n";
import { CHATS_PROJECT_ID } from "../lib/api-client";

interface RightPanelRailProps {
	activeProjectId: string | undefined;
	activeSessionId: string | undefined;
	contextData: SessionContextResponse | undefined;
	inspectData: SessionContextResponse | undefined;
	onToggleInspect: () => void;
	onCloseInspect: () => void;
	explorerTab: ExplorerTab | undefined;
	onToggleExplorerTab: (tab: ExplorerTab) => void;
	showTerminal: boolean;
	onToggleTerminal: () => void;
	runningProcessesCount: number;
	hasArtifacts: boolean;
	showMCP: boolean;
	onOpenMCP: () => void;
	showSettings: boolean;
	onOpenSettings: () => void;
	onSignOut: () => void;
}

function useGitChangedCount(projectId: string | undefined): number {
	const fileChangeTick = useLayoutStore((s) => s.fileChangeTick);
	const isRemoteDisconnected = useSessionStore(
		(s) => Boolean(projectId && s.projects.find((p) => p.id === projectId)?.remote && s.projects.find((p) => p.id === projectId)?.remoteDisconnected),
	);
	const [count, setCount] = useState(0);

	useEffect(() => {
		if (!projectId || isRemoteDisconnected) {
			setCount(0);
			return;
		}
		let cancelled = false;
		let controller: AbortController | undefined;

		const fetchCount = async () => {
			if (document.hidden) return;
			controller?.abort();
			controller = new AbortController();
			try {
				const token = getStoredToken();
				const headers: Record<string, string> = {};
				if (token !== undefined) headers["Authorization"] = `Bearer ${token}`;
				const qs = new URLSearchParams({ projectId });
				const res = await fetch(`/api/v1/git/status?${qs}`, {
					headers,
					signal: controller.signal,
				});
				if (!res.ok) return;
				const data = (await res.json()) as { isGitRepo?: boolean; files?: unknown[] };
				if (!cancelled) {
					setCount(data.isGitRepo && Array.isArray(data.files) ? data.files.length : 0);
				}
			} catch {
				// Ignore abort/network errors — badge simply keeps previous count.
			}
		};

		void fetchCount();
		const interval = window.setInterval(() => { void fetchCount(); }, 20_000);
		const onFocus = () => { void fetchCount(); };
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onFocus);

		return () => {
			cancelled = true;
			controller?.abort();
			window.clearInterval(interval);
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onFocus);
		};
	}, [projectId, isRemoteDisconnected, fileChangeTick]);

	return count;
}

function contextToneClass(data: SessionContextResponse | undefined): string {
	const pct = data?.contextUsage?.percent;
	if (typeof pct !== "number") return "";
	if (pct >= 85) return " is-crit";
	if (pct >= 65) return " is-warn";
	return "";
}

function formatBadgeCount(count: number): string {
	return count > 99 ? "99+" : String(count);
}

function RailItem({
	id,
	title,
	description,
	active,
	toneClass = "",
	badgeCount,
	badgeTone = "default",
	dot,
	hoveredId,
	onHover,
	onClick,
	children,
}: {
	id: string;
	title: string;
	description: string;
	active?: boolean;
	toneClass?: string;
	badgeCount?: number;
	badgeTone?: "default" | "running";
	dot?: "running" | "subtle" | "warn" | "crit";
	hoveredId: string | null;
	onHover: (id: string | null) => void;
	onClick: () => void;
	children: React.ReactNode;
}) {
	const showTooltip = hoveredId === id;
	const showBadge = typeof badgeCount === "number" && badgeCount > 0;
	return (
		<div
			className="right-rail-item"
			onMouseEnter={() => onHover(id)}
			onMouseLeave={() => onHover(null)}
		>
			<button
				type="button"
				className={`right-rail-btn${active ? " is-active" : ""}${toneClass}`}
				onClick={onClick}
				aria-label={title}
				aria-pressed={active}
			>
				{children}
				{showBadge ? (
					<span
						className={`right-rail-badge${badgeTone === "running" ? " is-running" : ""}${active ? " is-active" : ""}`}
						aria-hidden="true"
					>
						{formatBadgeCount(badgeCount)}
					</span>
				) : dot ? (
					<span
						className={`right-rail-dot${dot !== "subtle" ? ` is-${dot}` : ""}`}
						aria-hidden="true"
					/>
				) : null}
			</button>
			{showTooltip && (
				<div className="right-rail-tooltip" role="tooltip">
					<div className="right-rail-tooltip-title">{title}</div>
					<div className="right-rail-tooltip-desc">{description}</div>
				</div>
			)}
		</div>
	);
}

/**
 * Slim vertical right-edge panel rail (desktop only).
 * Shows clean panel icons with rich frosted hover cards on mouseover.
 */
export function RightPanelRail({
	activeProjectId,
	activeSessionId,
	contextData,
	inspectData,
	onToggleInspect,
	onCloseInspect,
	explorerTab,
	onToggleExplorerTab,
	showTerminal,
	onToggleTerminal,
	runningProcessesCount,
	hasArtifacts,
	showMCP,
	onOpenMCP,
	showSettings,
	onOpenSettings,
	onSignOut,
}: RightPanelRailProps) {
	const { t } = useI18n();
	const [hoveredId, setHoveredId] = useState<string | null>(null);
	const gitChangedCount = useGitChangedCount(activeProjectId);

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
			switch (e.code) {
				case "Digit1":
					e.preventDefault();
					onToggleInspect();
					break;
				case "Digit2":
					e.preventDefault();
					onToggleExplorerTab("files");
					break;
				case "Digit3":
					e.preventDefault();
					onToggleExplorerTab("git");
					break;
				case "Digit4":
					e.preventDefault();
					onToggleExplorerTab("artifacts");
					break;
				case "Digit5":
					e.preventDefault();
					onToggleExplorerTab("processes");
					break;
				case "Digit6":
					e.preventDefault();
					onToggleTerminal();
					break;
				case "Digit7":
					e.preventDefault();
					onToggleExplorerTab("system-prompt");
					break;
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [onToggleInspect, onToggleExplorerTab, onToggleTerminal]);

	const ctxPctNum = contextData?.contextUsage?.percent;
	const ctxPct =
		typeof ctxPctNum === "number"
			? `${Math.round(ctxPctNum)}% used`
			: "Token usage & compaction";
	const ctxDot =
		inspectData !== undefined
			? undefined
			: typeof ctxPctNum === "number" && ctxPctNum >= 85
				? "crit"
				: typeof ctxPctNum === "number" && ctxPctNum >= 65
					? "warn"
					: undefined;

	const isChatMode = activeProjectId === CHATS_PROJECT_ID;
	const showProjectTools = !isChatMode;

	return (
		<aside className="right-panel-rail" aria-label="Workspace panels">
			<div className="right-panel-rail-group">
				<div className="right-rail-popover-slot">
					<RailItem
						id="context"
						title="Context"
						description={ctxPct}
						active={inspectData !== undefined}
						toneClass={contextToneClass(contextData)}
						dot={ctxDot}
						hoveredId={inspectData !== undefined ? null : hoveredId}
						onHover={setHoveredId}
						onClick={onToggleInspect}
					>
						<ContextRing percent={ctxPctNum} size={18} strokeWidth={2.2} />
					</RailItem>
					{inspectData !== undefined && (
						<ContextInspectPopover
							data={inspectData}
							onClose={onCloseInspect}
							sessionId={activeSessionId}
						/>
					)}
				</div>

				{showProjectTools && (
					<>
						<RailItem
							id="files"
							title="Files"
							description="Browse & edit workspace files"
							active={explorerTab === "files"}
							hoveredId={hoveredId}
							onHover={setHoveredId}
							onClick={() => onToggleExplorerTab("files")}
						>
							<FolderOpen size={16} strokeWidth={1.75} />
						</RailItem>

						<RailItem
							id="git"
							title="Git"
							description={
								gitChangedCount > 0
									? `${gitChangedCount} changed file${gitChangedCount === 1 ? "" : "s"}`
									: "Changes, diffs & history"
							}
							active={explorerTab === "git"}
							badgeCount={gitChangedCount}
							hoveredId={hoveredId}
							onHover={setHoveredId}
							onClick={() => onToggleExplorerTab("git")}
						>
							<GitBranch size={16} strokeWidth={1.75} />
						</RailItem>
					</>
				)}

				<RailItem
					id="artifacts"
					title="Artifacts"
					description="Previews & generated outputs"
					active={explorerTab === "artifacts"}
					dot={hasArtifacts && explorerTab !== "artifacts" ? "subtle" : undefined}
					hoveredId={hoveredId}
					onHover={setHoveredId}
					onClick={() => onToggleExplorerTab("artifacts")}
				>
					<Layers size={16} strokeWidth={1.75} />
				</RailItem>

				{showProjectTools && (
					<>
						<RailItem
							id="processes"
							title="Processes"
							description={
								runningProcessesCount > 0
									? `${runningProcessesCount} background job(s) running`
									: "Background jobs & logs"
							}
							active={explorerTab === "processes"}
							badgeCount={runningProcessesCount}
							badgeTone="running"
							hoveredId={hoveredId}
							onHover={setHoveredId}
							onClick={() => onToggleExplorerTab("processes")}
						>
							<Activity size={16} strokeWidth={1.75} />
						</RailItem>

						<RailItem
							id="terminal"
							title="Terminal"
							description="Built-in terminal"
							active={showTerminal}
							hoveredId={hoveredId}
							onHover={setHoveredId}
							onClick={onToggleTerminal}
						>
							<Terminal size={16} strokeWidth={1.75} />
						</RailItem>

						<RailItem
							id="system-prompt"
							title="System prompt"
							description="Project prompt addendum"
							active={explorerTab === "system-prompt"}
							hoveredId={hoveredId}
							onHover={setHoveredId}
							onClick={() => onToggleExplorerTab("system-prompt")}
						>
							<Sparkles size={16} strokeWidth={1.75} />
						</RailItem>
					</>
				)}
			</div>

			<div className="right-panel-rail-group is-bottom">
				<RailItem
					id="mcp"
					title={t("sidebar.nav.mcp")}
					description="Configure MCP servers & tools"
					active={showMCP}
					hoveredId={hoveredId}
					onHover={setHoveredId}
					onClick={onOpenMCP}
				>
					<Blocks size={15} strokeWidth={1.75} />
				</RailItem>

				<RailItem
					id="settings"
					title={t("sidebar.nav.settings")}
					description="Theme, models & preferences"
					active={showSettings}
					hoveredId={hoveredId}
					onHover={setHoveredId}
					onClick={onOpenSettings}
				>
					<Settings size={15} strokeWidth={1.75} />
				</RailItem>

				<RailItem
					id="signout"
					title={t("sidebar.nav.signOut")}
					description="Sign out of this session"
					hoveredId={hoveredId}
					onHover={setHoveredId}
					onClick={onSignOut}
				>
					<LogOut size={15} strokeWidth={1.75} />
				</RailItem>
			</div>
		</aside>
	);
}
