// Optional test preload. Exercise the existing request handlers in memory
// without binding a port, dialing a host or falling through to native fetch.
import {Server} from 'node:http'
import {Socket,Server as NetServer} from 'node:net'
import {Readable} from 'node:stream'

const apps = new Map()
let counter = 10100
Socket.prototype.connect = NetServer.prototype.listen = () => { throw Error('Unexpected network access') }
Server.prototype.listen = function(port,host) {
  if (port !== 0 || host !== '127.0.0.1') throw Error('Unexpected listener')
  const id = ++counter
  apps.set(id,this)
  Object.defineProperty(this,'listening',{get:()=>apps.has(id)})
  this.address = () => ({port:id})
  this.closeAllConnections = () => {}
  this.close = done => {
    apps.delete(id)
    this.emit('close')
    done?.()
  }
  queueMicrotask(()=>this.emit('listening'))
  return this
}

globalThis.fetch = async (url,options={}) => {
  const u = new URL(url)
  const app = apps.get(Number(u.port))
  if (u.hostname !== '127.0.0.1' || !app) throw Error('Unexpected request')
  const req = Object.assign(Readable.from(options.body ? [Buffer.from(options.body)] : []),{
    url:u.pathname+u.search,method:options.method || 'GET',headers:options.headers || {},
    socket:{remoteAddress:'127.0.0.1'},
  })
  return new Promise((resolve,reject)=>{
    const headers = new Headers()
    let status
    const res = {
      setHeader:(key,value)=>headers.set(key,value),
      writeHead(code,data) {
        status = code
        for (const [k,v] of Object.entries(data)) headers.set(k,v)
      },
      end:body=>resolve(new Response(body,{status,headers})),
    }
    app.listeners('request')[0](req,res).catch(reject)
  })
}
