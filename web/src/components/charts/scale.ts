// Linear or logarithmic value axis of the charts that offer both (asset price, net worth): one choice for the whole
// app, kept per device, linear by default.
import { deviceSwitch } from '../deviceSwitch';

const logScale = deviceSwitch('wealthview.logScale');

export const setLogScale = logScale.set;
export const useLogScale = logScale.use;
