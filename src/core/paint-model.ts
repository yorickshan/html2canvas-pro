import { FEATURES } from './features';

// These names describe families of CSS paint behaviour. Keep detection
// lazy so importing the library on a server never commits to a model.
export const paintModel = () => FEATURES.CSS_PAINT_MODEL;
export const isBlink = (): boolean => paintModel() === 'blink';
export const isWebKit = (): boolean => paintModel() === 'webkit';
export const isGecko = (): boolean => paintModel() === 'gecko';
