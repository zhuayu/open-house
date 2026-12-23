// Scoped to temporary test instances. Block outbound TCP in the Node-side services,
// including URL redirects. Unix-domain sockets are used by the sidecar supervisor.
import net from 'node:net'
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function(...args) {
  const raw = Array.isArray(args[0]) ? args[0] : args
  const option = raw[0]
  const host = typeof option==='object' && option ? option.host || option.hostname : raw[1]
  if (typeof host==='string' && !['localhost','127.0.0.1','::1','[::1]'].includes(host)) {
    const err = Object.assign(new Error('Non-local connection disabled for Open House tests'),{code:'ENETUNREACH'})
    queueMicrotask(()=>this.destroy(err))
    return this
  }
  return connect.apply(this,args)
}
