// Model files in every format the catalog's viewer reads, for the model tests: a glTF with its
// buffer and texture in other files, an OBJ with a material library, text and binary FBX, STL, PLY.
import { Document, NodeIO } from "@gltf-transform/core"

/** A glTF whose buffer and texture live in other files, as exporters write it. */
export const gltfFiles = async (texture: Uint8Array): Promise<Record<string, Uint8Array>> => {
  const doc = new Document()
  const buffer = doc.createBuffer("ship").setURI("ship.bin")
  const position = doc.createAccessor().setType("VEC3").setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])).setBuffer(buffer)
  const uv = doc.createAccessor().setType("VEC2").setArray(new Float32Array([0, 0, 1, 0, 0, 1])).setBuffer(buffer)
  const image = doc.createTexture("hull").setImage(texture).setMimeType("image/png").setURI("tex/hull%20paint.png")
  const material = doc.createMaterial("hull").setBaseColorTexture(image)
  const scene = doc.createScene()
  doc.getRoot().setDefaultScene(scene)
  scene.addChild(doc.createNode("ship").setMesh(doc.createMesh("ship").addPrimitive(doc.createPrimitive().setAttribute("POSITION", position).setAttribute("TEXCOORD_0", uv).setMaterial(material))))
  const { json, resources } = await new NodeIO().writeJSON(doc)
  return { "ship.gltf": Buffer.from(JSON.stringify(json)), ...Object.fromEntries(Object.entries(resources).map(([uri, bytes]) => [decodeURIComponent(uri), bytes])) }
}

export const OBJ = "# a hull\nmtllib mats/ship.mtl\no Hull\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl hull\nf 1/1 2/2 3/3\n"
export const MTL = "newmtl hull\nKd 1 1 1\nmap_Kd -s 1 1 1 ../tex/hull.png\nmap_Bump bump.png\n"

/** A text FBX naming an unembedded texture by a Windows path, and an animated take. */
export const ASCII_FBX = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7400
}
Objects:  {
	Geometry: 100, "Geometry::Tri", "Mesh" {
		Vertices: *9 {
			a: 0,0,0,1,0,0,0,1,0
		}
		PolygonVertexIndex: *3 {
			a: 0,1,-3
		}
	}
	Model: 200, "Model::Tri", "Mesh" {
		Version: 232
	}
	Video: 500, "Video::Hull", "Clip" {
		Type: "Clip"
		Filename: "C:\\art\\tex\\hull.png"
		RelativeFilename: "..\\tex\\hull.png"
	}
	Video: 501, "Video::Decal", "Clip" {
		RelativeFilename: "decal.png"
		Content: ,
			"iVBORw0KGgo="
	}
	AnimationStack: 600, "AnimStack::Spin", "" {
	}
	AnimationLayer: 700, "AnimLayer::Base", "" {
	}
	AnimationCurveNode: 800, "AnimCurveNode::R", "" {
	}
	AnimationStack: 601, "AnimStack::Take 001", "" {
	}
}
Connections:  {
	C: "OO",200,0
	C: "OO",100,200
	C: "OO",700,600
	C: "OO",800,700
}
`

type Prop = readonly ["S", string] | readonly ["L", bigint] | readonly ["R", Uint8Array] | readonly ["d", Float64Array]
interface FbxNode { readonly name: string; readonly props?: ReadonlyArray<Prop>; readonly children?: ReadonlyArray<FbxNode> }

/** A binary FBX (version 7400, 32-bit offsets) holding these nodes. */
export const binaryFbx = (nodes: ReadonlyArray<FbxNode>): Buffer => {
  const prop = ([type, value]: Prop): Buffer => {
    if (type === "L") {
      const out = Buffer.alloc(9)
      out.write("L")
      out.writeBigInt64LE(value, 1)
      return out
    }
    if (type === "d") {
      const head = Buffer.alloc(13)
      head.write("d")
      head.writeUInt32LE(value.length, 1)
      return Buffer.concat([head, Buffer.from(value.buffer)])
    }
    const data = type === "S" ? Buffer.from(value, "utf8") : Buffer.from(value)
    const head = Buffer.alloc(5)
    head.write(type)
    head.writeUInt32LE(data.length, 1)
    return Buffer.concat([head, data])
  }
  const node = (spec: FbxNode, at: number): Buffer => {
    const name = Buffer.from(spec.name, "latin1")
    const props = Buffer.concat((spec.props ?? []).map(prop))
    let offset = at + 13 + name.length + props.length
    const children: Array<Buffer> = []
    for (const child of spec.children ?? []) {
      const bytes = node(child, offset)
      children.push(bytes)
      offset += bytes.length
    }
    if (children.length > 0) {
      children.push(Buffer.alloc(13))
      offset += 13
    }
    const head = Buffer.alloc(13)
    head.writeUInt32LE(offset, 0)
    head.writeUInt32LE(spec.props?.length ?? 0, 4)
    head.writeUInt32LE(props.length, 8)
    head[12] = name.length
    return Buffer.concat([head, name, props, ...children])
  }
  const header = Buffer.alloc(27)
  header.write("Kaydara FBX Binary  \0", "latin1")
  header[21] = 0x1a
  header.writeUInt32LE(7400, 23)
  const parts: Array<Buffer> = [header]
  let at = 27
  for (const spec of nodes) {
    const bytes = node(spec, at)
    parts.push(bytes)
    at += bytes.length
  }
  parts.push(Buffer.alloc(13))
  return Buffer.concat(parts)
}

export const BINARY_FBX = binaryFbx([
  { name: "FBXHeaderExtension", children: [{ name: "FBXVersion", props: [["L", 7400n]] }] },
  {
    name: "Objects",
    children: [
      { name: "Geometry", props: [["L", 9007199254740993n], ["S", "Tri\0\x01Geometry"], ["S", "Mesh"]], children: [{ name: "Vertices", props: [["d", new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0])]] }] },
      { name: "Video", props: [["L", 5n], ["S", "Hull\0\x01Video"], ["S", "Clip"]], children: [{ name: "RelativeFilename", props: [["S", "textures/hull.png"]] }, { name: "Content", props: [["R", new Uint8Array()]] }] },
      { name: "Video", props: [["L", 6n], ["S", "Decal\0\x01Video"], ["S", "Clip"]], children: [{ name: "RelativeFilename", props: [["S", "decal.png"]] }, { name: "Content", props: [["R", new Uint8Array([1, 2, 3])]] }] },
      { name: "AnimationStack", props: [["L", 9007199254740995n], ["S", "Walk\0\x01AnimStack"], ["S", ""]] },
      { name: "AnimationLayer", props: [["L", 7n], ["S", "Base\0\x01AnimLayer"], ["S", ""]] },
      { name: "AnimationCurveNode", props: [["L", 8n], ["S", "T\0\x01AnimCurveNode"], ["S", ""]] }
    ]
  },
  { name: "Connections", children: [{ name: "C", props: [["S", "OO"], ["L", 7n], ["L", 9007199254740995n]] }, { name: "C", props: [["S", "OO"], ["L", 8n], ["L", 7n]] }] }
])

export const STL_ASCII = "solid tri\n facet normal 0 0 1\n  outer loop\n   vertex 0 0 0\n   vertex 1 0 0\n   vertex 0 1 0\n  endloop\n endfacet\nendsolid tri\n"
export const stlBinary = (): Buffer => {
  const bytes = Buffer.alloc(84 + 50)
  bytes.write("solid but binary", 0, "latin1")
  bytes.writeUInt32LE(1, 80)
  for (const [i, value] of [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0].entries()) bytes.writeFloatLE(value, 84 + i * 4)
  return bytes
}
export const PLY = "ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n"

