import { useCallback, useEffect, useState } from "react";
import { MessageCircle, Sliders } from "lucide-react";
import { getUiSettings, updateUiSettings } from "../../lib/api-client";
import { usePreferencesStore } from "../../stores/preferences-store";
import { useI18n } from "../../hooks/useI18n";
import { SettingCard, SettingDivider, SettingRow, SettingToggle } from "./shared";

type ChatUiSettings = {
	stickyUserHeader?: boolean;
	flyToTop?: boolean;
	showTokenUsage?: boolean;
	compressImages?: boolean;
	showThinking?: boolean;
	groupedToolDisplay?: boolean;
	trailDefaultView?: "full" | "justify";
	showTurnFiles?: boolean;
	showTurnDuration?: boolean;
	swipeToOpenSidebar?: boolean;
};

/**
 * Chat & Behavior settings tab — layout behavior, streaming flow, tool trail
 * visibility, media compression, and touchscreen gestures.
 */
export function ChatTab() {
	const { t } = useI18n();

	const zSticky = usePreferencesStore((s) => s.stickyUserHeader);
	const zFly = usePreferencesStore((s) => s.flyToTop);
	const zToken = usePreferencesStore((s) => s.showTokenUsage);
	const zCompress = usePreferencesStore((s) => s.compressImages);
	const zThinking = usePreferencesStore((s) => s.showThinking);
	const zGrouped = usePreferencesStore((s) => s.groupedToolDisplay);
	const zTrailView = usePreferencesStore((s) => s.trailDefaultView);
	const zTurnFiles = usePreferencesStore((s) => s.showTurnFiles);
	const zTurnDuration = usePreferencesStore((s) => s.showTurnDuration);
	const zSwipeSidebar = usePreferencesStore((s) => s.swipeToOpenSidebar);

	const zSetSticky = usePreferencesStore((s) => s.setStickyUserHeader);
	const zSetFly = usePreferencesStore((s) => s.setFlyToTop);
	const zSetToken = usePreferencesStore((s) => s.setShowTokenUsage);
	const zSetCompress = usePreferencesStore((s) => s.setCompressImages);
	const zSetThinking = usePreferencesStore((s) => s.setShowThinking);
	const zSetGrouped = usePreferencesStore((s) => s.setGroupedToolDisplay);
	const zSetTrailView = usePreferencesStore((s) => s.setTrailDefaultView);
	const zSetTurnFiles = usePreferencesStore((s) => s.setShowTurnFiles);
	const zSetTurnDuration = usePreferencesStore((s) => s.setShowTurnDuration);
	const zSetSwipeSidebar = usePreferencesStore((s) => s.setSwipeToOpenSidebar);

	const [stickyUserHeader, setStickyUserHeader] = useState(zSticky);
	const [flyToTop, setFlyToTop] = useState(zFly);
	const [showTokenUsage, setShowTokenUsage] = useState(zToken);
	const [compressImages, setCompressImages] = useState(zCompress);
	const [showThinking, setShowThinking] = useState(zThinking);
	const [groupedToolDisplay, setGroupedToolDisplay] = useState(zGrouped);
	const [trailView, setTrailView] = useState<"full" | "justify">(zTrailView);
	const [showTurnFiles, setShowTurnFiles] = useState(zTurnFiles);
	const [showTurnDuration, setShowTurnDuration] = useState(zTurnDuration);
	const [swipeToOpenSidebar, setSwipeToOpenSidebar] = useState(zSwipeSidebar);

	useEffect(() => {
		let cancelled = false;
		getUiSettings()
			.then((server: ChatUiSettings) => {
				if (cancelled) return;
				if (typeof server.stickyUserHeader === "boolean") {
					setStickyUserHeader(server.stickyUserHeader);
					zSetSticky(server.stickyUserHeader);
				}
				if (typeof server.flyToTop === "boolean") {
					setFlyToTop(server.flyToTop);
					zSetFly(server.flyToTop);
				}
				if (typeof server.showTokenUsage === "boolean") {
					setShowTokenUsage(server.showTokenUsage);
					zSetToken(server.showTokenUsage);
				}
				if (typeof server.compressImages === "boolean") {
					setCompressImages(server.compressImages);
					zSetCompress(server.compressImages);
				}
				if (typeof server.showThinking === "boolean") {
					setShowThinking(server.showThinking);
					zSetThinking(server.showThinking);
				}
				if (typeof server.groupedToolDisplay === "boolean") {
					setGroupedToolDisplay(server.groupedToolDisplay);
					zSetGrouped(server.groupedToolDisplay);
				}
				if (
					server.trailDefaultView === "full" ||
					server.trailDefaultView === "justify"
				) {
					setTrailView(server.trailDefaultView);
					zSetTrailView(server.trailDefaultView);
				}
				if (typeof server.showTurnFiles === "boolean") {
					setShowTurnFiles(server.showTurnFiles);
					zSetTurnFiles(server.showTurnFiles);
				}
				if (typeof server.showTurnDuration === "boolean") {
					setShowTurnDuration(server.showTurnDuration);
					zSetTurnDuration(server.showTurnDuration);
				}
				if (typeof server.swipeToOpenSidebar === "boolean") {
					setSwipeToOpenSidebar(server.swipeToOpenSidebar);
					zSetSwipeSidebar(server.swipeToOpenSidebar);
				}
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, []); // eslint-disable-line react-hooks/exhaustive-deps

	const persist = useCallback((patch: ChatUiSettings) => {
		updateUiSettings(patch).catch(() => {});
	}, []);

	return (
		<div className="settings-appearance">
			<SettingCard
				icon={<MessageCircle size={15} />}
				title={t("settings.appearance.chat")}
				subtitle="Layout behavior, streaming flow, and execution trail visibility"
			>
				<SettingRow
					label={t("settings.appearance.stickyUserHeader")}
					hint="Pins your prompt header to the top when scrolling through long replies"
				>
					<SettingToggle
						checked={stickyUserHeader}
						onChange={(val) => {
							setStickyUserHeader(val);
							zSetSticky(val);
							persist({ stickyUserHeader: val });
						}}
						ariaLabel={t("settings.appearance.stickyUserHeader")}
					/>
				</SettingRow>

				<SettingDivider />

				<SettingRow
					label={t("settings.appearance.flyToTop")}
					hint={t("settings.appearance.flyToTopDesc")}
				>
					<SettingToggle
						checked={flyToTop}
						onChange={(val) => {
							setFlyToTop(val);
							zSetFly(val);
							persist({ flyToTop: val });
						}}
						ariaLabel={t("settings.appearance.flyToTop")}
					/>
				</SettingRow>

				<SettingDivider />

				<SettingRow
					label={t("settings.appearance.showTokenUsage")}
					hint="Show input and output token consumption chips on each turn"
				>
					<SettingToggle
						checked={showTokenUsage}
						onChange={(val) => {
							setShowTokenUsage(val);
							zSetToken(val);
							persist({ showTokenUsage: val });
						}}
						ariaLabel={t("settings.appearance.showTokenUsage")}
					/>
				</SettingRow>

				<SettingDivider />

				<SettingRow
					label={t("settings.appearance.showTurnFiles")}
					hint={t("settings.appearance.showTurnFilesDesc")}
				>
					<SettingToggle
						checked={showTurnFiles}
						onChange={(val) => {
							setShowTurnFiles(val);
							zSetTurnFiles(val);
							persist({ showTurnFiles: val });
						}}
						ariaLabel={t("settings.appearance.showTurnFiles")}
					/>
				</SettingRow>

				<SettingDivider />

				<SettingRow
					label="Turn duration"
					hint="Show how long the agent spent on each turn beside the Trail header"
				>
					<SettingToggle
						checked={showTurnDuration}
						onChange={(val) => {
							setShowTurnDuration(val);
							zSetTurnDuration(val);
							persist({ showTurnDuration: val });
						}}
						ariaLabel="Turn duration"
					/>
				</SettingRow>

				<SettingDivider />

				<SettingRow
					label={t("settings.appearance.showThinking")}
					hint="Render reasoning and thinking blocks emitted by compatible models"
				>
					<SettingToggle
						checked={showThinking}
						onChange={(val) => {
							setShowThinking(val);
							zSetThinking(val);
							persist({ showThinking: val });
						}}
						ariaLabel={t("settings.appearance.showThinking")}
					/>
				</SettingRow>

				<SettingDivider />

				<SettingRow
					label={t("settings.appearance.groupedToolDisplay")}
					hint={t("settings.appearance.groupedToolDisplayDesc")}
					alignTop={groupedToolDisplay}
				>
					<div
						style={{
							display: "flex",
							flexDirection: "column",
							alignItems: "flex-end",
							gap: 8,
						}}
					>
						<SettingToggle
							checked={groupedToolDisplay}
							onChange={(val) => {
								setGroupedToolDisplay(val);
								zSetGrouped(val);
								persist({ groupedToolDisplay: val });
							}}
							ariaLabel={t("settings.appearance.groupedToolDisplay")}
						/>
						{groupedToolDisplay && (
							<div className="settings-segmented">
								{(["justify", "full"] as const).map((v) => (
									<button
										key={v}
										type="button"
										className={`settings-segmented-btn ${trailView === v ? "active" : ""}`}
										onClick={() => {
											setTrailView(v);
											zSetTrailView(v);
											persist({ trailDefaultView: v });
										}}
										title={t("settings.appearance.trailHint")}
									>
										{v === "justify"
											? t("settings.appearance.trailAuto")
											: t("settings.appearance.trailExpandAll")}
									</button>
								))}
							</div>
						)}
					</div>
				</SettingRow>
			</SettingCard>

			<SettingCard
				icon={<Sliders size={15} />}
				title="Touch & Media"
				subtitle="Gestures for touchscreen navigation and media optimization"
			>
				<SettingRow
					label={t("settings.appearance.compressImages")}
					hint="Automatically downscale high-resolution images to conserve context tokens"
				>
					<SettingToggle
						checked={compressImages}
						onChange={(val) => {
							setCompressImages(val);
							zSetCompress(val);
							persist({ compressImages: val });
						}}
						ariaLabel={t("settings.appearance.compressImages")}
					/>
				</SettingRow>

				<SettingDivider />

				<SettingRow
					label={t("settings.appearance.swipeSidebar")}
					hint={t("settings.appearance.swipeSidebarHint")}
				>
					<SettingToggle
						checked={swipeToOpenSidebar}
						onChange={(val) => {
							setSwipeToOpenSidebar(val);
							zSetSwipeSidebar(val);
							persist({ swipeToOpenSidebar: val });
						}}
						ariaLabel={t("settings.appearance.swipeSidebar")}
					/>
				</SettingRow>
			</SettingCard>
		</div>
	);
}
