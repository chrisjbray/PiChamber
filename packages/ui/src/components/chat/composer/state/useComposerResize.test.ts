import { describe, expect, test } from 'bun:test';
import { clampComposerHeight, composerHeightLimit, readComposerHeight } from './useComposerResize';

describe('manual composer height', () => {
    test('caps the editor against the visible viewport and reserves space for chrome and transcript', () => {
        expect(composerHeightLimit(900, 96)).toBe(495);
        expect(composerHeightLimit(300, 112)).toBe(116);
        expect(composerHeightLimit(160, 96)).toBe(52);
        expect(composerHeightLimit(1600, 96)).toBe(640);
    });

    test('clamps after a viewport shrink without losing the preferred height', () => {
        const preferred = 370;
        expect(clampComposerHeight(preferred, composerHeightLimit(300, 112))).toBe(116);
        expect(clampComposerHeight(preferred, composerHeightLimit(900, 112))).toBe(preferred);
        expect(clampComposerHeight(-100, 370)).toBe(52);
        expect(clampComposerHeight(101.8, 370)).toBe(102);
    });

    test('missing or invalid storage restores auto-grow; valid heights round-trip', () => {
        for (const invalid of [null, '', 'auto', 'Infinity', '-300', '52.3', '641']) {
            expect(readComposerHeight(invalid)).toBeNull();
        }
        for (const height of [52, 323, 640]) expect(readComposerHeight(String(height))).toBe(height);
    });
});
