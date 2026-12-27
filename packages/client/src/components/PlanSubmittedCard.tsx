import React, { useState } from "react";
import type { ToolRendererProps } from "../lib/tool-registry";
import { usePlanReviewStore } from "../stores/plan-review-store";
import { Check, ClipboardList, ExternalLink, ChevronDown, ChevronRight } from "lucide-react";

export const PlanSubmittedCard: React.FC<ToolRendererProps> = ({ part, inTrail = false }) => {
  const filePath = String(part.args?.filePath ?? "PLAN.md");
  const details = part.details as { approved?: boolean; feedback?: string } | undefined;
  const isPending = part.state === "running" || (part.state as string) === "input-available";
  const isApproved = details?.approved === true;
  const isRejected = details?.approved === false;

  const openFileReview = usePlanReviewStore((s) => s.openFileReview);
  const submitDecision = usePlanReviewStore((s) => s.submitDecision);
  const submitting = usePlanReviewStore((s) => s.submitting);
  const [expanded, setExpanded] = useState(false);

  const handleOpenReview = () => {
    openFileReview(filePath);
  };

  const handleQuickApprove = () => {
    submitDecision({ approved: true });
  };

  const statusTone = isPending ? "pending" : isApproved ? "approved" : isRejected ? "rejected" : "saved";
  const statusLabel = isPending
    ? "Awaiting Review"
    : isApproved
    ? "Plan Approved"
    : isRejected
    ? "Revisions Requested"
    : "Plan Saved";

  // Compact single-line milestone when rendered inside the Trail spine so the
  // vertical timeline stays unbroken. Settled plans stay compact (expandable
  // for feedback); pending plans pin their full action card below the Trail.
  if (inTrail) {
    const hasFeedback = Boolean(details?.feedback);
    return (
      <div className={`trail-milestone is-${statusTone}`}>
        <div
          className={`trail-milestone-row${hasFeedback ? " clickable" : ""}`}
          onClick={hasFeedback ? () => setExpanded((o) => !o) : handleOpenReview}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              if (hasFeedback) setExpanded((o) => !o);
              else handleOpenReview();
            }
          }}
        >
          <span className="trail-milestone-icon" aria-hidden="true">
            <ClipboardList size={11} />
          </span>
          <span className="trail-milestone-title">Plan</span>
          <span className="trail-milestone-path" title={filePath}>
            {filePath}
          </span>
          <span className={`plan-status-pill is-${statusTone}`}>{statusLabel}</span>
          <button
            type="button"
            className="trail-milestone-link"
            onClick={(e) => {
              e.stopPropagation();
              handleOpenReview();
            }}
            title="Open plan in side panel"
          >
            <ExternalLink size={11} />
            <span>View</span>
          </button>
          {hasFeedback && (
            <span className="trail-milestone-chevron" aria-hidden="true">
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </span>
          )}
        </div>
        {expanded && details?.feedback && (
          <div className="trail-milestone-detail">
            &ldquo;{details.feedback}&rdquo;
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`plan-submitted-card is-${statusTone}`}>
      <div className="plan-submitted-header">
        <div className="plan-submitted-heading">
          <span className="plan-submitted-icon-wrap" aria-hidden="true">
            <ClipboardList size={15} />
          </span>
          <div>
            <div className="plan-submitted-title">Plan Submitted for Review</div>
            <div className="plan-submitted-path">{filePath}</div>
          </div>
        </div>

        <span className={`plan-status-pill is-${statusTone}`}>{statusLabel}</span>
      </div>

      {details?.feedback && (
        <div className="plan-submitted-feedback">&ldquo;{details.feedback}&rdquo;</div>
      )}

      <div className="plan-submitted-actions">
        <button
          type="button"
          onClick={handleOpenReview}
          className={`plan-submitted-btn${isPending ? " is-primary" : ""}`}
        >
          <ExternalLink size={13} />
          <span>{isPending ? "Review Plan in Side Panel" : "View Plan"}</span>
        </button>

        {isPending && (
          <button
            type="button"
            onClick={handleQuickApprove}
            disabled={submitting}
            className="plan-submitted-btn is-approve"
          >
            <Check size={13} strokeWidth={2.5} />
            <span>Quick Approve</span>
          </button>
        )}
      </div>
    </div>
  );
};
