/**
 * Skills Tab — list all discovered pi agent skills with enable/disable
 * toggles, diagnostics display, search filtering, and editing.
 */
import { useEffect, useState, useMemo, useRef } from "react";
import { Download, Upload } from "lucide-react";
import {
  listSkills,
  setSkillEnabled,
  setAllSkillsEnabled,
  exportSkillsBundle,
  importSkills,
  type SkillExportBundle,
} from "../lib/api-client";
import type { SkillSummary, SkillDiagnostic, SkillsListResponse } from "../lib/api-client/types";
import { confirmDialog } from "../stores/dialog-store";
import { SkillEditor } from "./SkillEditor";
import { useI18n } from "../hooks/useI18n";

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

interface Props {
  onError: (msg: string | undefined) => void;
}

export function SkillsTab({ onError }: Props) {
  const { t } = useI18n();
  const [data, setData] = useState<SkillsListResponse | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [editingSkill, setEditingSkill] = useState<SkillSummary | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refresh = async () => {
    onError(undefined);
    try {
      const result = await listSkills();
      setData(result);
    } catch (err) {
      onError(`Failed to load skills: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleToggle = async (skill: SkillSummary, nextEnabled: boolean) => {
    setBusy(true);
    try {
      await setSkillEnabled(skill.name, nextEnabled);
      await refresh();
    } catch (err) {
      onError(`Toggle failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAll = async () => {
    if (!data) return;
    setBusy(true);
    try {
      const nextEnabled = Boolean(data.disableAll);
      await setAllSkillsEnabled(nextEnabled);
      await refresh();
    } catch (err) {
      onError(`Toggle all failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExportAll = async () => {
    setBusy(true);
    setNotice(null);
    onError(undefined);
    try {
      const bundle = await exportSkillsBundle();
      if (bundle.skills.length === 0) {
        setNotice("No user or project skills to export.");
        return;
      }
      const date = new Date().toISOString().slice(0, 10);
      downloadTextFile(
        `pi-kot-skills-${date}.json`,
        JSON.stringify(bundle, null, 2) + "\n",
        "application/json",
      );
      setNotice(`Exported ${bundle.skills.length} skill${bundle.skills.length === 1 ? "" : "s"}.`);
    } catch (err) {
      onError(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExportOne = async (skill: SkillSummary) => {
    setBusy(true);
    setNotice(null);
    onError(undefined);
    try {
      const bundle = await exportSkillsBundle(skill.name);
      const item = bundle.skills[0];
      if (!item) {
        onError(`Could not export skill "${skill.name}".`);
        return;
      }
      if (item.files && item.files.length > 0) {
        downloadTextFile(
          `${skill.name}.pi-kot-skill.json`,
          JSON.stringify(bundle, null, 2) + "\n",
          "application/json",
        );
      } else {
        downloadTextFile(`${skill.name}.SKILL.md`, item.content, "text/markdown");
      }
      setNotice(`Exported "${skill.name}".`);
    } catch (err) {
      onError(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const runImport = async (
    payload: { bundle?: SkillExportBundle; markdown?: { name: string; content: string } },
    overwrite = false,
  ) => {
    const res = await importSkills({ ...payload, overwrite });
    if (res.skipped.length > 0 && !overwrite) {
      const ok = await confirmDialog({
        title: "Overwrite existing skills?",
        message: `${res.skipped.length} skill${res.skipped.length === 1 ? "" : "s"} already exist: ${res.skipped.join(", ")}. Overwrite?`,
        confirmText: "Overwrite",
      });
      if (ok) {
        const retry = await importSkills({ ...payload, overwrite: true });
        await refresh();
        const parts = [`Imported ${retry.imported.length}`];
        if (retry.errors.length > 0) parts.push(`${retry.errors.length} error(s)`);
        setNotice(`${parts.join(", ")}.`);
        return;
      }
    }
    if (res.imported.length > 0) await refresh();
    const parts: string[] = [];
    if (res.imported.length > 0) parts.push(`Imported ${res.imported.length}`);
    if (res.skipped.length > 0) parts.push(`skipped ${res.skipped.length}`);
    if (res.errors.length > 0) parts.push(`${res.errors.length} error(s)`);
    setNotice(parts.length > 0 ? `${parts.join(", ")}.` : "No changes.");
    if (res.errors.length > 0 && res.imported.length === 0) {
      onError(res.errors.map((e) => `${e.name}: ${e.reason}`).join("; "));
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setNotice(null);
    onError(undefined);
    try {
      const text = await file.text();
      if (/\.json$/i.test(file.name)) {
        const parsed = JSON.parse(text) as SkillExportBundle;
        await runImport({ bundle: parsed });
      } else {
        await runImport({ markdown: { name: file.name, content: text } });
      }
    } catch (err) {
      onError(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  // ── Filtering ───────────────────────────────────────────────────────

  const filtered = useMemo(() => {
    if (!data) return [];
    let list = data.skills;
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (s: SkillSummary) =>
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          s.filePath.toLowerCase().includes(q),
      );
    }
    if (sourceFilter !== "all") {
      list = list.filter((s: SkillSummary) => s.source === sourceFilter);
    }
    return list;
  }, [data, search, sourceFilter]);

  // ── Source counts for filter button labels ──────────────────────────

  const sourceCounts = useMemo(() => {
    if (!data) return {} as Record<string, number>;
    const counts: Record<string, number> = {};
    for (const s of data.skills) {
      counts[s.source] = (counts[s.source] ?? 0) + 1;
    }
    return counts;
  }, [data]);

  const hasDiagnostics =
    data && data.diagnostics && data.diagnostics.length > 0;

  if (data === undefined) {
    return <p className="settings-hint">{t("settings.skills.loading")}</p>;
  }

  return (
    <div style={{
      height: editingSkill ? "100%" : undefined,
      display: editingSkill ? "flex" : undefined,
      flexDirection: "column",
      minHeight: 0,
      minWidth: 0,
      maxWidth: "100%",
      overflow: editingSkill ? "hidden" : undefined,
      overflowX: "hidden",
    }}>
      {!editingSkill && (
        <p className="settings-hint">
          {t("settings.skills.description")}
        </p>
      )}

      {/* ── Diagnostics banner ──────────────────────────────────────── */}
      {hasDiagnostics && (
        <div style={{ marginBottom: 12 }}>
          {data!.diagnostics.map((d: SkillDiagnostic, i: number) => (
            <DiagnosticBanner key={i} diagnostic={d} />
          ))}
        </div>
      )}

      {/* ── Toolbar: search + filters ───────────────────────────────── */}
      {!editingSkill && (
      <div
        style={{
          display: "flex",
          gap: 8,
          alignItems: "center",
          marginBottom: 10,
          flexWrap: "wrap",
        }}
      >
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("settings.skills.searchPlaceholder")}
          className="settings-input"
          style={{ flex: 1, minWidth: 140 }}
        />
        <div style={{ display: "flex", gap: 4, alignItems: "center", flexWrap: "wrap", maxWidth: "100%" }}>
          {(["all", "global", "project", "extension"] as const).map((f) => {
            const count =
              f === "all" ? data.skills.length : (sourceCounts[f] ?? 0);
            return (
              <button
                key={f}
                onClick={() => setSourceFilter(f)}
                className={`settings-tab ${sourceFilter === f ? "settings-tab-active" : ""}`}
                style={{
                  fontSize: 11,
                  padding: "2px 8px",
                  borderRadius: 4,
                  border: "none",
                  cursor: "pointer",
                }}
              >
                {f === "all"
                  ? t("settings.skills.allCount").replace("{count}", String(count))
                  : `${f} (${count})`}
              </button>
            );
          })}
          <button
            onClick={() => void handleToggleAll()}
            disabled={busy}
            className="settings-tab"
            style={{
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 4,
              border: "1px solid var(--border, rgba(255,255,255,0.15))",
              cursor: busy ? "not-allowed" : "pointer",
              color: data.disableAll ? "var(--accent, #6366f1)" : "var(--danger, #e74c3c)",
              fontWeight: 500,
            }}
          >
            {data.disableAll ? t("settings.skills.enableAll") : t("settings.skills.disableAll")}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.md,.markdown"
            onChange={(e) => void handleImportFile(e)}
            style={{ display: "none" }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
            className="settings-tab"
            title="Import skills (.json bundle or SKILL.md)"
            style={{
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              cursor: busy ? "not-allowed" : "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <Upload size={11} />
            <span>Import</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportAll()}
            disabled={busy}
            className="settings-tab"
            title="Export all global & project skills as JSON bundle"
            style={{
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 4,
              border: "1px solid var(--border)",
              cursor: busy ? "not-allowed" : "pointer",
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
            }}
          >
            <Download size={11} />
            <span>Export</span>
          </button>
        </div>
      </div>
      )}

      {!editingSkill && notice && (
        <div
          className="settings-hint"
          style={{
            marginBottom: 8,
            padding: "6px 10px",
            borderRadius: 6,
            background: "var(--bg-glass)",
            border: "1px solid var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          {notice}
        </div>
      )}

      {/* ── Skills list or inline editor ──────────────────────────── */}
      {editingSkill ? (
        <SkillEditor
          skill={editingSkill}
          onBack={() => setEditingSkill(null)}
          onSaved={() => void refresh()}
          onError={(msg) => onError(msg)}
        />
      ) : (
        <>
          {filtered.length === 0 && (
            <p className="settings-hint" style={{ marginTop: 16 }}>
              {search
                ? t("settings.skills.noSkillsMatch").replace("{search}", search)
                : t("settings.skills.noSkillsFound")}
            </p>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {filtered.map((skill) => (
              <SkillCard
                key={`${skill.source}:${skill.filePath}`}
                skill={skill}
                onToggle={(next) => void handleToggle(skill, next)}
                onEdit={() => setEditingSkill(skill)}
                onExport={() => void handleExportOne(skill)}
                disabled={busy}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// ── Skill Card ─────────────────────────────────────────────────────────

function SkillCard({
  skill,
  onToggle,
  onEdit,
  onExport,
  disabled,
}: {
  skill: SkillSummary;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onExport: () => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const sourceLabel =
    skill.source === "extension"
      ? t("settings.skills.sourceExtension").replace("{path}", skill.extensionPath ?? "unknown")
      : skill.source === "project"
        ? t("settings.skills.sourceProject")
        : t("settings.skills.sourceGlobal");

  const sourceBadgeClass =
    skill.source === "extension"
      ? "settings-badge settings-badge-off"
      : skill.source === "project"
        ? "settings-badge"
        : "settings-badge settings-badge-on";

  return (
    <div
      className="settings-card"
      style={{
        opacity: skill.effective ? 1 : 0.55,
        transition: "opacity 0.15s",
      }}
    >
      {/* Header row */}
      <div
        style={{
          display: "flex",
          alignItems: "flex-start",
          gap: 10,
        }}
      >
        {/* Toggle switch */}
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            cursor: disabled ? "not-allowed" : "pointer",
            flexShrink: 0,
            marginTop: 2,
          }}
        >
          <input
            type="checkbox"
            checked={skill.effective}
            disabled={disabled}
            onChange={(e) => onToggle(e.target.checked)}
            style={{
              width: 15,
              height: 15,
              accentColor: "var(--accent-text)",
              cursor: "inherit",
            }}
          />
        </label>

        {/* Main content */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {/* ── Action buttons ──────────────────────────────────────── */}
          <div
            style={{
              display: "flex",
              gap: 4,
              justifyContent: "flex-end",
              marginBottom: 4,
            }}
          >
            <button
              type="button"
              onClick={onExport}
              disabled={disabled}
              title="Export this skill"
              style={{
                fontSize: 10,
                padding: "2px 8px",
                borderRadius: 4,
                border: "1px solid var(--border-color)",
                background: "transparent",
                color: "var(--text-secondary)",
                cursor: disabled ? "not-allowed" : "pointer",
                fontWeight: 600,
              }}
            >
              Export
            </button>
            <button
              onClick={onEdit}
              disabled={skill.source === "extension"}
              title={skill.source === "extension" ? t("settings.skills.editExtensionDisabled") : t("settings.skills.editSkill")}
              style={{
                fontSize: 10,
                padding: "2px 8px",
                borderRadius: 4,
                border: "1px solid var(--border-color)",
                background: "transparent",
                color: skill.source === "extension" ? "var(--text-dim)" : "var(--text-secondary)",
                cursor: skill.source === "extension" ? "not-allowed" : "pointer",
                fontWeight: 600,
                opacity: skill.source === "extension" ? 0.5 : 1,
              }}
            >
              {t("settings.skills.edit")}
            </button>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: "var(--text-primary)",
              }}
            >
              {skill.name}
            </span>
            <span className={sourceBadgeClass}>{skill.source}</span>
            {skill.disableModelInvocation && (
              <span
                className="settings-badge settings-badge-off"
                title={t("settings.skills.manualOnlyTitle")}
              >
                {t("settings.skills.manualOnly")}
              </span>
            )}
            {skill.projectOverride !== undefined && (
              <span
                className={
                  skill.projectOverride === "enabled"
                    ? "settings-badge settings-badge-on"
                    : "settings-badge settings-badge-off"
                }
                title={t("settings.skills.projectOverrideActive")}
                style={{ fontSize: 10 }}
              >
                {skill.projectOverride === "enabled"
                  ? t("settings.skills.projectOn")
                  : t("settings.skills.projectOff")}
              </span>
            )}
          </div>

          <p
            style={{
              fontSize: 11,
              color: "var(--text-secondary)",
              margin: "2px 0 0",
              lineHeight: 1.4,
            }}
          >
            {skill.description}
          </p>

          <div
            style={{
              fontSize: 10,
              color: "var(--text-dim)",
              marginTop: 2,
              display: "flex",
              gap: 8,
              flexWrap: "wrap",
              alignItems: "center",
            }}
          >
            <span title={skill.filePath}>
              {skill.filePath.length > 60
                ? "…" + skill.filePath.slice(-57)
                : skill.filePath}
            </span>
            <span>·</span>
            <span>{sourceLabel}</span>
            {!skill.effective && (
              <>
                <span>·</span>
                <span style={{ color: "var(--danger, #e74c3c)" }}>{t("settings.skills.disabled")}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Diagnostic Banner ──────────────────────────────────────────────────

function DiagnosticBanner({ diagnostic }: { diagnostic: SkillDiagnostic }) {
  const { t } = useI18n();
  const isError = diagnostic.type === "error";
  const isCollision = diagnostic.type === "collision";

  const bg = isError
    ? "rgba(231, 76, 60, 0.08)"
    : isCollision
      ? "rgba(243, 156, 18, 0.08)"
      : "rgba(243, 156, 18, 0.05)";
  const border = isError
    ? "1px solid rgba(231, 76, 60, 0.3)"
    : isCollision
      ? "1px solid rgba(243, 156, 18, 0.3)"
      : "1px solid rgba(243, 156, 18, 0.2)";
  const label = isError ? t("settings.skills.diagnosticError") : isCollision ? t("settings.skills.diagnosticCollision") : t("settings.skills.diagnosticWarning");

  return (
    <div
      style={{
        padding: "8px 10px",
        borderRadius: 6,
        background: bg,
        border,
        marginBottom: 6,
        fontSize: 12,
        lineHeight: 1.4,
      }}
    >
      <strong style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: 0.5 }}>
        {label}
      </strong>
      : {diagnostic.message}
      {diagnostic.path && (
        <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 4 }}>
          {diagnostic.path}
        </div>
      )}
      {diagnostic.collision && (
        <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 4 }}>
          {t("settings.skills.diagnosticWinner").replace("{path}", diagnostic.collision.winnerPath)}
          <br />
          {t("settings.skills.diagnosticLoser").replace("{path}", diagnostic.collision.loserPath)}
        </div>
      )}
    </div>
  );
}
