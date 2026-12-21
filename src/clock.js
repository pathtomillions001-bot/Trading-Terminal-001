/** The terminal's clock. Always real time, except in the demo, which runs as if it were mid-session. */
let offset = 0;
export const now = () => Date.now() + offset;
export const setNow = ms => {
  offset = ms - Date.now();
};
