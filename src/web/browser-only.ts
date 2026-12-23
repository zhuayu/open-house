// Match the browser external provided by Vite for the Loader's Node-only
// filesystem path. Any attempt to use it from the renderer is a build bug.
export default new Proxy({}, {
  get() {
    throw new Error('The Harness browser loader cannot access Node filesystem services')
  },
})
