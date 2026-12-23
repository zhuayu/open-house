// Bake local meshes for the bundled homepage. The preview sandbox deliberately
// disallows fetch(), worker creation and WebAssembly. Only geometry is shipped.
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

const design = resolve(import.meta.dirname, '../design')
const web = createRequire(resolve(design, 'apps/web/package.json'))
const assets = resolve(design, 'plugins/_official/examples/open-design-homepage/assets')
const THREE = web('three')
const { GLTFLoader } = web('three/addons/loaders/GLTFLoader.js')

// Use only the wrapper and WebAssembly from the locked Three.js package.
// The wrapper is a classic browser script, not an ES module.
async function decoder() {
  const library = name => readFile(web.resolve('three/examples/jsm/libs/draco/gltf/' + name))
  const factory = runInNewContext(String(await library('draco_wasm_wrapper.js')) + ';DracoDecoderModule',
    { TextDecoder, setTimeout, clearTimeout, console })
  const draco = await factory({wasmBinary:await library('draco_decoder.wasm')})
  function extract(Type, count, fill) {
    const size = Type.BYTES_PER_ELEMENT * count
    const pointer = draco._malloc(size)
    try {
      if (!fill(size,pointer)) throw new Error('Could not decode a showcase attribute')
      return new Type(draco.HEAPF32.buffer,pointer,count).slice()
    } finally { draco._free(pointer) }
  }
  return {
    preload() {},
    decodeDracoFile(buffer, done, ids) {
      const mesh = new draco.Mesh()
      const reader = new draco.Decoder()
      try {
        const status = reader.DecodeArrayToMesh(new Int8Array(buffer), buffer.byteLength, mesh)
        if (!status.ok()) throw new Error(status.error_msg())
        const result = new THREE.BufferGeometry()
        for (const name of ['position','normal']) {
          const attr = reader.GetAttributeByUniqueId(mesh,ids[name])
          const data = extract(Float32Array,mesh.num_points()*3,(bytes,ptr)=>
            reader.GetAttributeDataArrayForAllPoints(mesh,attr,draco.DT_FLOAT32,bytes,ptr))
          result.setAttribute(name,new THREE.BufferAttribute(data,3))
        }
        const indices = extract(Uint32Array,mesh.num_faces()*3,(bytes,ptr)=>
          reader.GetTrianglesUInt32Array(mesh,bytes,ptr))
        result.setIndex(new THREE.BufferAttribute(indices,1))
        done(result)
      } finally {
        draco.destroy(reader)
        draco.destroy(mesh)
      }
    }
  }
}

function encodeMesh(mesh) {
  const g = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld)
  if (!g.index || g.attributes.position.count > 65535) throw new Error('Unexpected showcase mesh')
  const encode = array => Buffer.from(array.buffer).toString('base64')
  // The original shader uses positions and normals. Keep the static data
  // independent of Three.js object identities and material implementations.
  const vec = name => {
    const a = g.attributes[name]
    return encode(Float32Array.from({length:3*a.count},(_,i)=>a.getComponent(Math.floor(i/3),i%3)))
  }
  return [vec('position'), vec('normal'), encode(Uint16Array.from(g.index.array))]
}

// This function is emitted as static JavaScript next to the preview assets.
function createScene(three, name) {
  const scene = new three.Group()
  const decode = (value,Type) => new Type(Uint8Array.from(atob(value),ch=>ch.charCodeAt(0)).buffer)
  for (const [position,normal,index] of window.openhouseMeshes[name]) {
    const geo = new three.BufferGeometry()
    geo.setAttribute('position',new three.BufferAttribute(decode(position,Float32Array),3))
    geo.setAttribute('normal',new three.BufferAttribute(decode(normal,Float32Array),3))
    geo.setIndex(new three.BufferAttribute(decode(index,Uint16Array),1))
    scene.add(new three.Mesh(geo))
  }
  return {scene}
}

export async function prepareShowcase() {
  const manager = new THREE.LoadingManager()
  manager.setURLModifier(url=>{
    if (!url.startsWith('data:')) throw new Error('Only embedded model data is supported')
    return url
  })
  const loader = new GLTFLoader(manager).setDRACOLoader(await decoder())
  const data = {}
  // Node 24 lacks the DOM event used by FileLoader for data URL progress.
  const shim = !globalThis.ProgressEvent
  if (shim) globalThis.ProgressEvent = class extends Event {}
  try {
    for (const file of ['hello.gltf','cursor.glb','cnt.gltf']) {
      const buffer = await readFile(resolve(assets,'model',file))
      const input = buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength)
      const {scene} = await loader.parseAsync(input,'')
      scene.updateMatrixWorld(true)
      const meshes = []
      scene.traverse(object=>{ if (object.isMesh) meshes.push(encodeMesh(object)) })
      if (!meshes.length) throw new Error('Empty showcase asset ' + file)
      data['assets/model/'+file] = meshes
    }
  } finally { if (shim) delete globalThis.ProgressEvent }
  const target = resolve(assets,'geometry')
  await mkdir(target,{recursive:true})
  await writeFile(resolve(target,'models.js'),
    'window.openhouseMeshes='+JSON.stringify(data)+';\nwindow.openhouseScene='+createScene.toString()+';\n')
}
if (import.meta.main) await prepareShowcase()
