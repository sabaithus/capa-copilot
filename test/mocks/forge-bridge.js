/** Test double for @forge/bridge: invoke goes to whatever resolver the test installs. */
let handler = async () => {
  throw new Error('no resolver installed');
};
export const setInvoke = (fn) => {
  handler = fn;
};
export const invoke = (functionKey, payload) => handler(functionKey, payload);
export const router = { open: async () => {}, navigate: async () => {} };
export const view = { getContext: async () => ({}) };
