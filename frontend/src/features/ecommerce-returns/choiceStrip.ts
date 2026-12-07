/**
 * Two-up choice strip used by the e-commerce screens (status / platform tabs, return-type radios).
 * DEC-79 wave 5.6: replaces the borrowed `gate-return-type` rules from goods-slips/gateForm.css
 * with token classes. The callers keep their own roles (tab / radio), aria state and test ids;
 * the selected look keys off `aria-checked` (radios) or `aria-selected` (tabs).
 */
export const CHOICE_STRIP = 'grid grid-cols-2 gap-2';

export const CHOICE_OPTION =
  'min-h-[52px] cursor-pointer rounded-control border-[1.5px] border-border bg-surface px-3 py-2.5 text-center text-[length:inherit] font-semibold leading-[inherit] text-foreground transition-colors hover:bg-raised focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 aria-checked:border-primary aria-checked:bg-primary aria-checked:text-primary-foreground aria-checked:hover:bg-primary-hover aria-selected:border-primary aria-selected:bg-primary aria-selected:text-primary-foreground aria-selected:hover:bg-primary-hover';
