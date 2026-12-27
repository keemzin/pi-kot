import { useEffect, useState } from "react";
import {
	PieChart,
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
import type { ExplorerTab } from "../stores/layout-store";
import type { SessionContextResponse } from "../lib/api-client/types";
import { ContextInspectPopover } from "./ContextBar";
import { useI18n } from "../hooks/useI18n";

interface RightPanelRailProps {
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

function contextToneClass(data: SessionContextResponse | undefined): string {
	const pct = data?.contextUsage?.percent;
	if (typeof pct !== "number") return "";
	if (pct >= 85) return " is-crit";
	if (pct >= 65) return " is-warn";
	return "";
}

function RailItem({
	id,
	title,
	description,
	active,
	toneClass = "",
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
	dot?: "running" | "subtle";
	hoveredId: string | null;
	onHover: (id: string | null) => void;
	onClick: () => void;
	children: React.ReactNode;
}) {
	const showTooltip = hoveredId === id;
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
				{dot === "running" && (
					<span className="right-rail-dot is-running" aria-hidden="true" />
				)}
				{dot === "subtle" && (
					<span className="right-rail-dot" aria-hidden="true" />
				)}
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
					onToggleTerminal();
					break;
				case "Digit5":
					e.preventDefault();
					onToggleExplorerTab("processes");
					break;
				case "Digit6":
					e.preventDefault();
					onToggleExplorerTab("artifacts");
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

	const ctxPct =
		typeof contextData?.contextUsage?.percent === "number"
			? `${Math.round(contextData.contextUsage.percent)}% used`
			: "Token usage & compaction";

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
						hoveredId={inspectData !== undefined ? null : hoveredId}
						onHover={setHoveredId}
						onClick={onToggleInspect}
					>
						<PieChart size={16} strokeWidth={1.75} />
					</RailItem>
					{inspectData !== undefined && (
						<ContextInspectPopover
							data={inspectData}
							onClose={onCloseInspect}
							sessionId={activeSessionId}
						/>
					)}
				</div>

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
					description="Changes, diffs & history"
					active={explorerTab === "git"}
					hoveredId={hoveredId}
					onHover={setHoveredId}
					onClick={() => onToggleExplorerTab("git")}
				>
					<GitBranch size={16} strokeWidth={1.75} />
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
					id="processes"
					title="Processes"
					description={
						runningProcessesCount > 0
							? `${runningProcessesCount} background job(s) running`
							: "Background jobs & logs"
					}
					active={explorerTab === "processes"}
					dot={runningProcessesCount > 0 ? "running" : undefined}
					hoveredId={hoveredId}
					onHover={setHoveredId}
					onClick={() => onToggleExplorerTab("processes")}
				>
					<Activity size={16} strokeWidth={1.75} />
				</RailItem>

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
