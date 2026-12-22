/** Quick check: can this computer reach MT5 through the Python bridge, with the saved settings? */
import { MT5Manager } from '../src/mt5.js';

const mt5 = new MT5Manager({});
console.log(`MT5 mode: ${mt5.effectiveMode()} (configured: ${mt5.settings.mode})`);
console.log(`Settings: ${mt5.file}`);
const r = await mt5.testConnection();
if (r.ok) {
  console.log(`Connected through ${r.python}:`);
  console.log(JSON.stringify(r.account, null, 2));
} else {
  console.log(`MT5 not connected: ${r.error}`);
  process.exitCode = 1;
}
await mt5.shutdown();
