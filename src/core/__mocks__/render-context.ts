import { Context } from '../context';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';

// Use the test document's real CSSOM and an isolated, typed rendering context.
export const createRealContext = (): Context =>
    new Context(
        { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
        new Bounds(0, 0, 800, 600),
        new Html2CanvasConfig({ window })
    );
