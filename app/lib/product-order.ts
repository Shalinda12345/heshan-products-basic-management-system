// The order products are listed in on every screen. Names not in this list go after it, A to Z.
export const PRODUCT_DISPLAY_ORDER = [
    "Rs. 10 Milk Ice Packet",
    "Rs. 10 Fruit Ice Packet",
    "Rs. 20 Milk Ice Packet",
    "Rs. 20 Fruit Ice Packet",
    "Rs. 30 Milk Ice Packet",
    "Drink Cup",
];

const POSITION = new Map(PRODUCT_DISPLAY_ORDER.map((name, index) => [name, index]));

// Returns a new array in display order; the input is left unchanged
export function sortProductsForDisplay<T extends { product_name: string }>(rows: T[]): T[] {
    const rank = (name: string) => POSITION.get(name) ?? PRODUCT_DISPLAY_ORDER.length;
    return [...rows].sort((a, b) => rank(a.product_name) - rank(b.product_name) || a.product_name.localeCompare(b.product_name));
}

// Active products first, keeping the display order inside each group (sort is stable).
// Returns a new array; the input is left unchanged.
export function sortActiveFirst<T extends { is_active: boolean }>(rows: T[]): T[] {
    return [...rows].sort((a, b) => Number(b.is_active) - Number(a.is_active));
}
