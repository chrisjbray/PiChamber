import React from 'react';

const STORAGE_KEY = 'pichamber.composer.editor-height';
const MIN_HEIGHT = 52;
const MAX_HEIGHT = 640;
const STEP = 24;

export function composerHeightLimit(visibleHeight: number, chromeHeight: number): number {
    // Leave space for the transcript (or draft welcome) as well as the actual
    // controls, attachments and status rows outside the editor.
    return Math.max(MIN_HEIGHT, Math.floor(Math.min(MAX_HEIGHT, visibleHeight * 0.55, visibleHeight - chromeHeight - 72)));
}

export function clampComposerHeight(height: number, max: number): number {
    return Math.round(Math.min(max, Math.max(MIN_HEIGHT, height)));
}

export function readComposerHeight(value: string | null): number | null {
    const height = Number(value);
    return Number.isInteger(height) && height >= MIN_HEIGHT && height <= MAX_HEIGHT ? height : null;
}

type Drag = { target: HTMLElement; id: number; y: number; height: number };

export function useComposerResize(enabled: boolean) {
    const editorAreaRef = React.useRef<HTMLDivElement>(null);
    const editorId = React.useId();
    const [preferred, setPreferred] = React.useState(() => {
        try { return readComposerHeight(window.localStorage.getItem(STORAGE_KEY)); } catch { return null; }
    });
    const [preview, setPreview] = React.useState<number | null>(null);
    const [geometry, setGeometry] = React.useState({ height: MIN_HEIGHT, max: MAX_HEIGHT });
    const drag = React.useRef<Drag | null>(null);
    const previewFrame = React.useRef(0);

    const stopDrag = React.useCallback(() => {
        cancelAnimationFrame(previewFrame.current);
        previewFrame.current = 0;
        const current = drag.current;
        drag.current = null;
        if (current?.target.hasPointerCapture(current.id)) current.target.releasePointerCapture(current.id);
    }, []);

    React.useLayoutEffect(() => {
        const editor = editorAreaRef.current;
        if (!enabled || !editor) {
            setPreview(null);
            return;
        }
        const form = editor.closest('form');
        const bound = editor.closest('[data-composer-bound]');
        const viewport = window.visualViewport;
        let frame = 0;
        const measure = () => {
            frame = 0;
            const rect = bound?.getBoundingClientRect();
            const top = viewport?.offsetTop ?? 0;
            const bottom = Math.min(window.innerHeight, top + (viewport?.height ?? window.innerHeight));
            const visible = Math.max(0, Math.min(rect?.bottom ?? bottom, bottom) - Math.max(rect?.top ?? top, top));
            const height = editor.offsetHeight;
            const max = composerHeightLimit(visible, Math.max(0, (form?.offsetHeight ?? height) - height));
            setGeometry((previous) => previous.max === max && previous.height === height ? previous : { height, max });
        };
        const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
        measure();
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : undefined;
        for (const element of [editor, form, bound]) if (element) observer?.observe(element);
        window.addEventListener('resize', schedule);
        viewport?.addEventListener('resize', schedule);
        viewport?.addEventListener('scroll', schedule);
        return () => {
            observer?.disconnect();
            window.removeEventListener('resize', schedule);
            viewport?.removeEventListener('resize', schedule);
            viewport?.removeEventListener('scroll', schedule);
            cancelAnimationFrame(frame);
            stopDrag();
        };
    }, [enabled, stopDrag]);

    const requested = preview ?? preferred;
    const height = enabled && requested !== null ? clampComposerHeight(requested, geometry.max) : undefined;
    const now = height ?? clampComposerHeight(geometry.height, geometry.max);
    const commit = (next: number | null) => {
        stopDrag();
        setPreview(null);
        setPreferred(next);
        try {
            if (next === null) window.localStorage.removeItem(STORAGE_KEY);
            else window.localStorage.setItem(STORAGE_KEY, String(next));
        } catch { /* Resize still works with storage disabled. */ }
    };
    const cancel = (event: React.PointerEvent<HTMLElement>) => {
        if (drag.current?.id !== event.pointerId) return;
        stopDrag();
        setPreview(null);
    };

    return {
        editorAreaRef, editorId, height,
        manual: preferred !== null,
        reset: () => commit(null),
        handle: {
            'aria-valuemin': MIN_HEIGHT,
            'aria-valuemax': geometry.max,
            'aria-valuenow': now,
            'aria-valuetext': `${now} pixels${height === undefined ? ', automatic' : ''}`,
            onPointerDown(event: React.PointerEvent<HTMLElement>) {
                if (!event.isPrimary || event.button !== 0 || drag.current) return;
                // Do not move focus out of CodeMirror or dismiss a soft keyboard.
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { target: event.currentTarget, id: event.pointerId, y: event.clientY, height: editorAreaRef.current?.offsetHeight ?? now };
            },
            onPointerMove(event: React.PointerEvent<HTMLElement>) {
                const current = drag.current;
                if (!current || current.id !== event.pointerId) return;
                const delta = current.y - event.clientY;
                if (Math.abs(delta) < 3 && !previewFrame.current && preview === null) return;
                cancelAnimationFrame(previewFrame.current);
                previewFrame.current = requestAnimationFrame(() => {
                    previewFrame.current = 0;
                    setPreview(clampComposerHeight(current.height + delta, geometry.max));
                });
            },
            onPointerUp(event: React.PointerEvent<HTMLElement>) {
                const current = drag.current;
                if (!current || current.id !== event.pointerId) return;
                const delta = current.y - event.clientY;
                if (Math.abs(delta) < 3) cancel(event);
                else commit(clampComposerHeight(current.height + delta, geometry.max));
            },
            onPointerCancel: cancel,
            onLostPointerCapture: cancel,
            onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
                let next: number | null;
                switch (event.key) {
                    case 'ArrowUp': next = now + STEP; break;
                    case 'ArrowDown': next = now - STEP; break;
                    case 'Home': next = MIN_HEIGHT; break;
                    case 'End': next = geometry.max; break;
                    case 'Enter': case 'Escape': next = null; break;
                    default: return;
                }
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Escape' && drag.current) {
                    stopDrag();
                    setPreview(null);
                    return;
                }
                commit(next === null ? null : clampComposerHeight(next, geometry.max));
            },
        },
    };
}
