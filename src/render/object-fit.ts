import { OBJECT_FIT, ObjectFit } from '../css/property-descriptors/object-fit';
import { LengthPercentage, getAbsoluteValue } from '../css/types/length-percentage';

export interface ObjectFitBox {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface ObjectFitRendering {
    sx: number;
    sy: number;
    sw: number;
    sh: number;
    dx: number;
    dy: number;
    dw: number;
    dh: number;
}

export const calculateObjectFitRendering = (
    intrinsicWidth: number,
    intrinsicHeight: number,
    box: ObjectFitBox,
    objectFit: ObjectFit,
    objectPosition?: [LengthPercentage, LengthPercentage]
): ObjectFitRendering => {
    if (!(intrinsicWidth > 0 && intrinsicHeight > 0 && box.width > 0 && box.height > 0)) {
        return { sx: 0, sy: 0, sw: 0, sh: 0, dx: box.left, dy: box.top, dw: 0, dh: 0 };
    }

    // Determine the concrete object size before clipping. A large image with
    // the same aspect ratio as the box still needs to shrink for scale-down.
    let width = box.width;
    let height = box.height;
    if (objectFit === OBJECT_FIT.NONE) {
        width = intrinsicWidth;
        height = intrinsicHeight;
    } else if (
        objectFit === OBJECT_FIT.CONTAIN ||
        objectFit === OBJECT_FIT.COVER ||
        objectFit === OBJECT_FIT.SCALE_DOWN
    ) {
        const x = box.width / intrinsicWidth;
        const y = box.height / intrinsicHeight;
        let scale = objectFit === OBJECT_FIT.COVER ? Math.max(x, y) : Math.min(x, y);
        if (objectFit === OBJECT_FIT.SCALE_DOWN) scale = Math.min(1, scale);
        width = intrinsicWidth * scale;
        height = intrinsicHeight * scale;
    }

    // Percentages resolve against the remaining space, which may be
    // negative. Pixel lengths are offsets in CSS coordinates in all modes.
    const freeX = box.width - width;
    const freeY = box.height - height;
    const x = objectPosition ? getAbsoluteValue(objectPosition[0], freeX) : freeX / 2;
    const y = objectPosition ? getAbsoluteValue(objectPosition[1], freeY) : freeY / 2;
    const left = Math.max(0, x);
    const top = Math.max(0, y);
    const dw = Math.max(0, Math.min(box.width, x + width) - left);
    const dh = Math.max(0, Math.min(box.height, y + height) - top);
    const scaleX = intrinsicWidth / width;
    const scaleY = intrinsicHeight / height;
    return {
        sx: (left - x) * scaleX,
        sy: (top - y) * scaleY,
        sw: dw * scaleX,
        sh: dh * scaleY,
        dx: box.left + left,
        dy: box.top + top,
        dw,
        dh
    };
};
