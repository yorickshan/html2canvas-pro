// Only receiver-independent intrinsics. Brackets prevent the dotted
// injections from importing themselves. Separate bindings let a consumer
// of the validators drop all the functions used exclusively for painting.
export const PI = Math['PI'];
export const abs = Math['abs'];
export const atan2 = Math['atan2'];
export const cbrt = Math['cbrt'];
export const ceil = Math['ceil'];
export const cos = Math['cos'];
export const floor = Math['floor'];
export const fround = Math['fround'];
export const hypot = Math['hypot'];
export const max = Math['max'];
export const min = Math['min'];
export const round = Math['round'];
export const sign = Math['sign'];
export const sin = Math['sin'];
export const sqrt = Math['sqrt'];
export const trunc = Math['trunc'];
export const isFinite = Number['isFinite'];
export const isInteger = Number['isInteger'];
