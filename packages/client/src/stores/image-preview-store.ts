import { create } from "zustand";

export interface PreviewImageItem {
	url: string;
	filename: string;
	meta?: string;
}

interface ImagePreviewState {
	images: PreviewImageItem[];
	index: number;
	open: (images: PreviewImageItem[], index?: number) => void;
	close: () => void;
	prev: () => void;
	next: () => void;
}

export const useImagePreviewStore = create<ImagePreviewState>((set) => ({
	images: [],
	index: 0,
	open: (images, index = 0) => {
		if (images.length === 0) return;
		const clamped = Math.max(0, Math.min(images.length - 1, index));
		set({ images, index: clamped });
	},
	close: () => set({ images: [], index: 0 }),
	prev: () =>
		set((s) => ({
			index: s.images.length > 0 ? (s.index - 1 + s.images.length) % s.images.length : 0,
		})),
	next: () =>
		set((s) => ({
			index: s.images.length > 0 ? (s.index + 1) % s.images.length : 0,
		})),
}));
