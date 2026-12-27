import { useEffect } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useImagePreviewStore } from "../stores/image-preview-store";

/**
 * Shared full-screen image lightbox used by composer attachment cards
 * and sent user message attachments. Supports Esc close and arrow-key stepping.
 */
export function ImagePreviewModal() {
	const images = useImagePreviewStore((s) => s.images);
	const index = useImagePreviewStore((s) => s.index);
	const close = useImagePreviewStore((s) => s.close);
	const prev = useImagePreviewStore((s) => s.prev);
	const next = useImagePreviewStore((s) => s.next);

	const isOpen = images.length > 0;
	const current = isOpen ? images[index] : undefined;
	const hasMultiple = images.length > 1;

	useEffect(() => {
		if (!isOpen) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				close();
			} else if (hasMultiple && e.key === "ArrowLeft") {
				e.preventDefault();
				prev();
			} else if (hasMultiple && e.key === "ArrowRight") {
				e.preventDefault();
				next();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [isOpen, hasMultiple, close, prev, next]);

	if (!current) return null;

	return (
		<div
			className="img-lightbox-backdrop"
			role="dialog"
			aria-modal="true"
			aria-label={current.filename}
			onClick={close}
		>
			<div className="img-lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
				<div className="img-lightbox-caption">
					<span className="img-lightbox-filename" title={current.filename}>
						{current.filename}
					</span>
					{(current.meta || hasMultiple) && (
						<span className="img-lightbox-meta">
							{[
								hasMultiple ? `${index + 1} / ${images.length}` : undefined,
								current.meta,
							]
								.filter(Boolean)
								.join(" · ")}
						</span>
					)}
				</div>
				<button
					type="button"
					className="img-lightbox-close"
					onClick={close}
					aria-label="Close preview"
				>
					<X size={16} />
				</button>
			</div>

			<div className="img-lightbox-stage" onClick={(e) => e.stopPropagation()}>
				{hasMultiple && (
					<button
						type="button"
						className="img-lightbox-nav is-prev"
						onClick={prev}
						aria-label="Previous image"
					>
						<ChevronLeft size={20} />
					</button>
				)}
				<img
					src={current.url}
					alt={current.filename}
					className="img-lightbox-img"
				/>
				{hasMultiple && (
					<button
						type="button"
						className="img-lightbox-nav is-next"
						onClick={next}
						aria-label="Next image"
					>
						<ChevronRight size={20} />
					</button>
				)}
			</div>
		</div>
	);
}
