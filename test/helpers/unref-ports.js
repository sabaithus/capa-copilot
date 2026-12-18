/**
 * Bundled for node:test, React's act() cannot reach Node's setImmediate and queues each task
 * through a new MessageChannel whose port stays open after the task ran, so the test process
 * would never exit. Imported before React: each such channel closes once its message arrives.
 */
const NodeMessageChannel = globalThis.MessageChannel;
globalThis.MessageChannel = class {
  constructor() {
    const c = new NodeMessageChannel();
    this.port2 = c.port2;
    this.port1 = {
      set onmessage(fn) {
        c.port1.onmessage = (event) => {
          c.port1.close();
          fn(event);
        };
      },
    };
  }
};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
