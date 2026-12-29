import { ElementContainer, ElementContainerOptions, computedStyle } from '../element-container';
import { Context } from '../../core/context';
import { clientRectScale } from '../layout-zoom';
import { FEATURES } from '../../core/features';
import { isWebKit } from '../../core/paint-model';
import { parseSelectRow } from '../../css/parse';
import { Bounds } from '../../css/layout/bounds';
import type { Color } from '../../css/types/color';
import { controlLastAlign } from '../text-control';
import { displayText, elementLanguage } from '../text-container';
import { isListBox, isOptionElement } from '../node-type-guards';
import { adwaitaButton, darkControlScheme } from '../control-border';

export interface SelectRow {
    label: string;
    styles: ReturnType<typeof parseSelectRow> & { language?: string };
    bounds: Bounds;
    group: boolean;
    nested: boolean;
}

export class SelectElementContainer extends ElementContainer {
    readonly value: string;
    readonly textIndent: string;
    readonly nativeMenu: boolean;
    readonly systemMenu: boolean;
    readonly buttonColor?: Color;
    readonly arrowColor?: Color;
    readonly rows?: SelectRow[];

    override get hasText(): boolean {
        return this.rows ? this.rows.length > 0 : this.value.length > 0;
    }

    constructor(context: Context, element: HTMLSelectElement, options: ElementContainerOptions = {}) {
        const computed = computedStyle(context, element, options);
        super(context, element, options, computed);
        const appearance = computed.appearance || computed.webkitAppearance;
        const list = isListBox(element);
        this.nativeMenu = !list && (appearance === 'auto' || appearance === 'menulist-button');
        const adwaita = this.nativeMenu && FEATURES.ADWAITA_CONTROLS;
        this.systemMenu =
            this.nativeMenu &&
            isWebKit() &&
            !adwaita &&
            computed.borderRadius === '0px' &&
            this.styles.fontFamily.includes('-apple-system');
        if (adwaita) {
            const dark = darkControlScheme(computed, context.config.window);
            this.arrowColor = dark ? 0xeeeeecff : 0x2e3436ff;
            // The button survives a custom CSS background or border.
            this.controlFrame ??= adwaitaButton(dark, element.matches(':disabled'));
        } else if (this.systemMenu) {
            const dark = this.styles.backgroundColor === 0x1e1e1eff;
            const disabled = element.matches(':disabled');
            if (!disabled) this.buttonColor = this.styles.accentColor ?? (dark ? 0x145fceff : 0x097fffff);
            if (dark) this.styles.backgroundColor = disabled ? 0xffffff20 : 0xffffff40;
            else if (disabled && this.styles.backgroundColor === 0xffffffff) this.styles.backgroundColor = 0xffffff80;
        }
        this.textIndent = computed.textIndent;
        if (list) {
            this.value = '';
            this.rows = this.styles.isVisible() ? this.readRows(element, computed) : [];
            return;
        }
        this.styles.textAlign = controlLastAlign(context, computed, this.styles.textAlign);
        const option = element.options[element.selectedIndex];
        this.value = option ? displayText(option.label || option.text, this.styles) : '';
    }

    // The live rects include the list's scroll offset. Avoid parsing styles
    // or retaining any DOM for the (often much larger) offscreen population.
    private readRows(element: HTMLSelectElement, computed: CSSStyleDeclaration): SelectRow[] {
        const rows: SelectRow[] = [];
        const view = this.context.config.window;
        const webkit = isWebKit();
        const dark = webkit && darkControlScheme(computed, view);
        // Adwaita composites a translucent selection over the list's own
        // background, including an author colour or image.
        const selection = FEATURES.ADWAITA_CONTROLS ? (dark ? 0xffffff26 : 0x00000026) : dark ? 0x464646ff : 0xdcdcdcff;
        const scale = clientRectScale(element);
        const top = (this.bounds.top - this.context.windowBounds.top * (webkit ? scale : 1)) / scale;
        const bottom = top + this.bounds.height / scale;
        for (const item of element.querySelectorAll<HTMLOptionElement | HTMLOptGroupElement>('option,optgroup')) {
            const rect = item.getBoundingClientRect();
            if (!rect.width || !rect.height || rect.top >= bottom || rect.bottom <= top) continue;
            let bounds = Bounds.fromClientRect(this.context, rect, scale);
            const group = !isOptionElement(item);
            if (group) {
                // An optgroup's rect encloses its children. Only the part
                // preceding the first displayed option belongs to its label.
                for (let child = item.firstElementChild; child; child = child.nextElementSibling) {
                    const option = child.getBoundingClientRect();
                    if (!option.height) continue;
                    bounds = bounds.add(0, 0, 0, (option.top - rect.bottom) * scale);
                    break;
                }
                if (bounds.height <= 0 || bounds.top + bounds.height <= this.bounds.top) continue;
            }
            const source = view.getComputedStyle(item);
            if (
                source.display === 'none' ||
                source.opacity === '0' ||
                (source.visibility && source.visibility !== 'visible')
            )
                continue;
            const styles: SelectRow['styles'] = parseSelectRow(this.context, source);
            styles.language = elementLanguage(item);
            // WebKit list boxes use text-align even when the option has
            // inherited a different alignment for the final line.
            styles.textAlign = controlLastAlign(
                this.context,
                source,
                styles.textAlign,
                webkit ? 'auto' : source.textAlignLast
            );
            if (webkit) {
                // WebKit uses the list font and a system selection palette
                // even if getComputedStyle(option) reports author colours.
                styles.fontFamily = this.styles.fontFamily;
                styles.fontSize = this.styles.fontSize;
                styles.fontStyle = this.styles.fontStyle;
                styles.letterSpacing = this.styles.letterSpacing;
                if (!group && item.selected) {
                    styles.backgroundColor = selection;
                    if (!item.matches(':disabled')) styles.webkitTextFillColor = dark ? 0xffffffff : 0x000000ff;
                }
            }
            const label = displayText(item.label || (group ? '' : item.text), styles);
            rows.push({ bounds, styles, label, group, nested: item.parentElement?.tagName === 'OPTGROUP' });
        }
        return rows;
    }
}
